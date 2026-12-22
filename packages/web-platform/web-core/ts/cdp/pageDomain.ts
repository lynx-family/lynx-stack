// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  CDP_OVERLAY_ATTRIBUTE,
  CDPProtocolError,
  type CaptureScreenshotParams,
  type CaptureScreenshotResult,
} from './types.js';

type VideoWithFrameCallback =
  & Omit<
    HTMLVideoElement,
    'requestVideoFrameCallback' | 'cancelVideoFrameCallback'
  >
  & {
    requestVideoFrameCallback?: (callback: () => void) => number;
    cancelVideoFrameCallback?: (handle: number) => void;
  };

interface SavedOverlayVisibility {
  element: HTMLElement;
  visibility: string;
  priority: string;
}

function isVideoReady(video: HTMLVideoElement): boolean {
  return (
    video.readyState >= 2
    && video.videoWidth > 0
    && video.videoHeight > 0
  );
}

/**
 * Implements the mocked CDP `Page` domain (`Page.enable`, `Page.disable`,
 * `Page.captureScreenshot`) using browser screen capture (`getDisplayMedia`)
 * paired with HTML5 `<video>` and `<canvas>` frame extraction.
 */
export class PageDomain {
  readonly #lynxView: HTMLElement;
  #stream: MediaStream | null = null;
  #trackCleanup: Array<() => void> = [];

  constructor(lynxView: HTMLElement) {
    this.#lynxView = lynxView;
  }

  enable(): Record<string, never> {
    return {};
  }

  disable(): Record<string, never> {
    this.#stopStream();
    return {};
  }

  async captureScreenshot(
    params?: CaptureScreenshotParams,
  ): Promise<CaptureScreenshotResult> {
    const format = params?.format ?? 'png';
    if (format !== 'png' && format !== 'jpeg' && format !== 'webp') {
      throw new CDPProtocolError(
        `Invalid screenshot format: ${String(format)}`,
        -32602,
      );
    }

    if (params?.quality !== undefined) {
      if (
        typeof params.quality !== 'number'
        || !Number.isFinite(params.quality)
        || params.quality < 0
        || params.quality > 100
      ) {
        throw new CDPProtocolError(
          'quality must be between 0 and 100',
          -32602,
        );
      }
    }

    if (params?.clip !== undefined) {
      const { x, y, width, height, scale = 1 } = params.clip;
      if (
        !Number.isFinite(x)
        || !Number.isFinite(y)
        || !Number.isFinite(width)
        || !Number.isFinite(height)
        || !Number.isFinite(scale)
        || width <= 0
        || height <= 0
        || scale <= 0
      ) {
        throw new CDPProtocolError('Invalid clip dimensions', -32602);
      }
    }

    const mimeType = `image/${format}`;
    const encoderOptions = format === 'png' || params?.quality === undefined
      ? undefined
      : Math.min(1, Math.max(0, params.quality / 100));

    const stream = await this.#getOrRequestStream();

    const doc = this.#lynxView.ownerDocument;
    if (!doc) {
      throw new CDPProtocolError(
        'Cannot capture screenshot without an ownerDocument',
        -32000,
      );
    }

    const hiddenOverlays = this.#hideOverlays(doc);
    const video = doc.createElement('video');
    try {
      video.muted = true;
      video.playsInline = true;
      video.autoplay = true;
      video.srcObject = stream;

      await this.#waitForVideoReady(video);
      await this.#waitForVideoFrame(video);

      if (video.videoWidth <= 0 || video.videoHeight <= 0) {
        throw new CDPProtocolError(
          'Failed to capture non-empty video frame',
          -32000,
        );
      }

      const win = doc.defaultView
        ?? (typeof window !== 'undefined' ? window : undefined);
      const viewportW = win?.innerWidth || video.videoWidth || 1;
      const viewportH = win?.innerHeight || video.videoHeight || 1;
      const scaleX = video.videoWidth / viewportW;
      const scaleY = video.videoHeight / viewportH;
      const dpr = win?.devicePixelRatio || 1;

      let sx: number;
      let sy: number;
      let sw: number;
      let sh: number;
      let destW: number;
      let destH: number;

      if (params?.clip) {
        const { x, y, width, height, scale = 1 } = params.clip;
        sx = x * scaleX;
        sy = y * scaleY;
        sw = width * scaleX;
        sh = height * scaleY;
        destW = Math.max(1, Math.round(width * scale * dpr));
        destH = Math.max(1, Math.round(height * scale * dpr));
      } else {
        sx = 0;
        sy = 0;
        sw = video.videoWidth;
        sh = video.videoHeight;
        destW = Math.max(1, video.videoWidth);
        destH = Math.max(1, video.videoHeight);
      }

      const canvas = doc.createElement('canvas');
      canvas.width = destW;
      canvas.height = destH;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new CDPProtocolError(
          'Failed to acquire 2D canvas context',
          -32000,
        );
      }

      ctx.drawImage(video, sx, sy, sw, sh, 0, 0, destW, destH);
      const dataUrl = canvas.toDataURL(mimeType, encoderOptions);
      const base64Data = dataUrl.replace(/^data:[^;]+;base64,/, '');
      return { data: base64Data };
    } finally {
      if (typeof video.pause === 'function') {
        video.pause();
      }
      video.srcObject = null;
      this.#restoreOverlays(hiddenOverlays);
    }
  }

  dispose(): void {
    this.#stopStream();
  }

  #stopStream(): void {
    for (const cleanup of this.#trackCleanup) {
      cleanup();
    }
    this.#trackCleanup = [];

    if (this.#stream) {
      let tracks: MediaStreamTrack[] = [];
      if (typeof this.#stream.getTracks === 'function') {
        tracks = this.#stream.getTracks();
      } else if (typeof this.#stream.getVideoTracks === 'function') {
        tracks = this.#stream.getVideoTracks();
      }
      for (const track of tracks) {
        track.stop();
      }
      this.#stream = null;
    }
  }

  async #getOrRequestStream(): Promise<MediaStream> {
    if (this.#stream) {
      const videoTracks = typeof this.#stream.getVideoTracks === 'function'
        ? this.#stream.getVideoTracks()
        : [];
      const firstTrack = videoTracks[0];
      if (firstTrack && firstTrack.readyState === 'live') {
        return this.#stream;
      }
      this.#stopStream();
    }

    const viewNav = this.#lynxView.ownerDocument?.defaultView?.navigator;
    const globalNav = typeof navigator !== 'undefined' ? navigator : undefined;
    let mediaDevices: MediaDevices | undefined;
    if (
      viewNav?.mediaDevices
      && typeof viewNav.mediaDevices.getDisplayMedia === 'function'
    ) {
      mediaDevices = viewNav.mediaDevices;
    } else if (
      globalNav?.mediaDevices
      && typeof globalNav.mediaDevices.getDisplayMedia === 'function'
    ) {
      mediaDevices = globalNav.mediaDevices;
    }

    if (!mediaDevices) {
      throw new CDPProtocolError(
        'Screen capture is not supported in this browser environment (navigator.mediaDevices.getDisplayMedia unavailable)',
        -32000,
      );
    }

    let stream: MediaStream;
    try {
      stream = await mediaDevices.getDisplayMedia({
        video: {
          displaySurface: 'browser',
        } as MediaTrackConstraints,
        audio: false,
        preferCurrentTab: true,
        selfBrowserSurface: 'include',
      } as DisplayMediaStreamOptions);
    } catch (err) {
      if (err instanceof CDPProtocolError) {
        throw err;
      }
      const message = err instanceof Error ? err.message : String(err);
      throw new CDPProtocolError(
        `Screen capture authorization failed: ${message}`,
        -32000,
      );
    }

    this.#stream = stream;
    const videoTracks = typeof stream.getVideoTracks === 'function'
      ? stream.getVideoTracks()
      : [];
    for (const track of videoTracks) {
      if (typeof track.addEventListener === 'function') {
        const onEnded = () => {
          if (this.#stream === stream) {
            this.#stopStream();
          }
        };
        track.addEventListener('ended', onEnded);
        this.#trackCleanup.push(() => {
          if (typeof track.removeEventListener === 'function') {
            track.removeEventListener('ended', onEnded);
          }
        });
      }
    }

    return stream;
  }

  async #waitForVideoReady(video: HTMLVideoElement): Promise<void> {
    if (!isVideoReady(video)) {
      await new Promise<void>((resolve, reject) => {
        const cleanup = () => {
          video.removeEventListener('loadeddata', onLoadedData);
          video.removeEventListener('loadedmetadata', onLoadedMetadata);
          video.removeEventListener('canplay', onLoadedData);
          video.removeEventListener('error', onError);
        };
        const onLoadedData = () => {
          if (video.videoWidth > 0 && video.videoHeight > 0) {
            cleanup();
            resolve();
          }
        };
        const onLoadedMetadata = () => {
          if (isVideoReady(video)) {
            cleanup();
            resolve();
          }
        };
        const onError = () => {
          cleanup();
          reject(
            new CDPProtocolError(
              'Failed to decode screen capture video frame',
              -32000,
            ),
          );
        };
        video.addEventListener('loadeddata', onLoadedData);
        video.addEventListener('loadedmetadata', onLoadedMetadata);
        video.addEventListener('canplay', onLoadedData);
        video.addEventListener('error', onError);
        if (isVideoReady(video)) {
          cleanup();
          resolve();
        }
      });
    }

    if (typeof video.play === 'function') {
      try {
        await video.play();
      } catch {
        // Ignore play rejections when frame data is already decoded (e.g. headless/mocks).
      }
    }
  }

  async #waitForVideoFrame(video: HTMLVideoElement): Promise<void> {
    const rvfcVideo = video as VideoWithFrameCallback;
    if (typeof rvfcVideo.requestVideoFrameCallback !== 'function') {
      return;
    }

    await new Promise<void>((resolve) => {
      let settled = false;
      let handle: number | undefined;
      const done = () => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        if (
          handle !== undefined
          && typeof rvfcVideo.cancelVideoFrameCallback === 'function'
        ) {
          try {
            rvfcVideo.cancelVideoFrameCallback(handle);
          } catch {
            // Ignore cancellation errors in mocked environments.
          }
        }
        done();
      }, 50);

      handle = rvfcVideo.requestVideoFrameCallback!(() => {
        done();
      });
    });
  }

  #hideOverlays(doc: Document): SavedOverlayVisibility[] {
    const saved: SavedOverlayVisibility[] = [];
    const seen = new Set<HTMLElement>();
    const collect = (root: ParentNode | null | undefined) => {
      if (!root || typeof root.querySelectorAll !== 'function') {
        return;
      }
      const nodes = root.querySelectorAll(`[${CDP_OVERLAY_ATTRIBUTE}]`);
      for (let i = 0; i < nodes.length; i++) {
        const el = nodes[i] as HTMLElement;
        if (!el || !el.style || seen.has(el)) {
          continue;
        }
        seen.add(el);
        saved.push({
          element: el,
          visibility: el.style.getPropertyValue('visibility'),
          priority: el.style.getPropertyPriority('visibility'),
        });
        el.style.setProperty('visibility', 'hidden', 'important');
      }
    };

    collect(doc);
    collect(this.#lynxView.shadowRoot);
    return saved;
  }

  #restoreOverlays(saved: SavedOverlayVisibility[]): void {
    for (const entry of saved) {
      if (entry.visibility) {
        entry.element.style.setProperty(
          'visibility',
          entry.visibility,
          entry.priority,
        );
      } else {
        entry.element.style.removeProperty('visibility');
      }
    }
  }
}
