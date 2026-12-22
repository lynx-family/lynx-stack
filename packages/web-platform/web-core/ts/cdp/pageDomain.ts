// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  CDP_OVERLAY_ATTRIBUTE,
  CDPProtocolError,
  type CaptureScreenshotParams,
  type CaptureScreenshotResult,
} from './types.js';

type RVFCKeys = 'requestVideoFrameCallback' | 'cancelVideoFrameCallback';
type RVFC = Omit<HTMLVideoElement, RVFCKeys> & {
  requestVideoFrameCallback?: (cb: () => void) => number;
  cancelVideoFrameCallback?: (id: number) => void;
};

function fail(msg: string, code = -32000): never {
  throw new CDPProtocolError(msg, code);
}

export class PageDomain {
  readonly #view: HTMLElement;
  #stream: MediaStream | null = null;
  constructor(lynxView: HTMLElement) {
    this.#view = lynxView;
  }
  enable = (): Record<string, never> => ({});
  disable = (): Record<string, never> => (this.dispose(), {});
  dispose(): void {
    this.#stream?.getTracks().forEach((t) => t.stop());
    this.#stream = null;
  }

  async captureScreenshot(
    params?: CaptureScreenshotParams,
  ): Promise<CaptureScreenshotResult> {
    const { format = 'png', quality: q, clip } = params ?? {};
    if (!['png', 'jpeg', 'webp'].includes(format)) {
      fail(`Invalid screenshot format: ${String(format)}`, -32602);
    }
    if (q !== undefined && !(typeof q === 'number' && q >= 0 && q <= 100)) {
      fail('quality must be between 0 and 100', -32602);
    }
    const sc = clip?.scale ?? 1;
    if (clip) {
      const { x, y, width: w, height: h } = clip;
      const ok = [x, y, w, h, sc].every(Number.isFinite) && w > 0 && h > 0
        && sc > 0;
      if (!ok) fail('Invalid clip dimensions', -32602);
    }

    const stream = await this.#getStream();
    const doc = this.#view.ownerDocument;
    const sel = `[${CDP_OVERLAY_ATTRIBUTE}]`;
    const overlays = [
      ...doc.querySelectorAll<HTMLElement>(sel),
      ...(this.#view.shadowRoot?.querySelectorAll<HTMLElement>(sel) ?? []),
    ];
    const prev = overlays.map((el) => {
      const v = el.style.visibility;
      el.style.setProperty('visibility', 'hidden', 'important');
      return v;
    });

    const video = doc.createElement('video');
    try {
      video.muted = video.playsInline = video.autoplay = true;
      video.srcObject = stream;
      await this.#waitForFrame(video);
      const { videoWidth: vw, videoHeight: vh } = video;
      if (vw <= 0 || vh <= 0) fail('Failed to capture non-empty video frame');
      const win = doc.defaultView ?? window;
      const rx = vw / (win.innerWidth || vw);
      const ry = vh / (win.innerHeight || vh);
      const dpr = sc * (win.devicePixelRatio || 1);
      const rect: [number, number, number, number] = clip
        ? [clip.x * rx, clip.y * ry, clip.width * rx, clip.height * ry]
        : [0, 0, vw, vh];

      const canvas = doc.createElement('canvas');
      canvas.width = clip ? Math.max(1, Math.round(clip.width * dpr)) : vw;
      canvas.height = clip ? Math.max(1, Math.round(clip.height * dpr)) : vh;
      const ctx = canvas.getContext('2d') ?? fail('Failed to get 2D context');
      ctx.drawImage(video, ...rect, 0, 0, canvas.width, canvas.height);
      const enc = format === 'png' || q === undefined ? undefined : q / 100;
      const url = canvas.toDataURL(`image/${format}`, enc);
      return { data: url.replace(/^data:[^;]+;base64,/, '') };
    } finally {
      video.pause();
      video.srcObject = null;
      overlays.forEach((el, i) => (el.style.visibility = prev[i]!));
    }
  }

  async #getStream(): Promise<MediaStream> {
    if (this.#stream?.getVideoTracks()[0]?.readyState === 'live') {
      return this.#stream;
    }
    this.dispose();
    const gdm = navigator.mediaDevices?.getDisplayMedia;
    if (!gdm) fail('Screen capture unavailable (getDisplayMedia missing)');
    const opts = {
      video: { displaySurface: 'browser' },
      audio: false,
      preferCurrentTab: true,
      selfBrowserSurface: 'include',
    } as DisplayMediaStreamOptions;
    let stream: MediaStream;
    try {
      stream = await gdm.call(navigator.mediaDevices, opts);
    } catch (e) {
      fail(
        `Screen capture failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
    this.#stream = stream;
    const onEnd = () => {
      if (this.#stream === stream) this.dispose();
    };
    stream.getVideoTracks().forEach((t) => t.addEventListener('ended', onEnd));
    return stream;
  }

  async #waitForFrame(video: HTMLVideoElement): Promise<void> {
    if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
      await new Promise<void>((res, rej) => {
        const ac = new AbortController();
        const o = { signal: ac.signal };
        const ok = (ev: Event) => {
          if (ev.type === 'loadedmetadata' && video.readyState < 2) return;
          if (video.videoWidth > 0 && video.videoHeight > 0) {
            ac.abort();
            res();
          }
        };
        for (const e of ['loadeddata', 'loadedmetadata', 'canplay']) {
          video.addEventListener(e, ok, o);
        }
        video.addEventListener('error', () => {
          ac.abort();
          rej(new CDPProtocolError('Video decode failed', -32000));
        }, o);
      });
    }
    await video.play().catch(() => {});
    const rvfc = (video as RVFC).requestVideoFrameCallback;
    if ('requestVideoFrameCallback' in video && typeof rvfc === 'function') {
      await new Promise<void>((res) => {
        let h: number | undefined;
        const t = setTimeout(() => {
          if (h !== undefined) (video as RVFC).cancelVideoFrameCallback?.(h);
          res();
        }, 50);
        h = rvfc.call(video, () => (clearTimeout(t), res()));
      });
    }
  }
}
