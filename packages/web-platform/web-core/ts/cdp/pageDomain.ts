// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  CDP_OVERLAY_ATTRIBUTE,
  CDPProtocolError,
  type CaptureScreenshotParams,
  type CaptureScreenshotResult,
  type DOMNodeResolver,
} from './types.js';

type VideoFrameCallbackKeys =
  | 'requestVideoFrameCallback'
  | 'cancelVideoFrameCallback';

type VideoWithFrameCallback = Omit<HTMLVideoElement, VideoFrameCallbackKeys> & {
  requestVideoFrameCallback?: (callback: () => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

interface CropTargetToken {
  readonly __brand?: unique symbol;
}

interface CropTargetStatic {
  fromElement(element: Element): Promise<CropTargetToken>;
}

type CroppableVideoTrack = MediaStreamTrack & {
  cropTo?: (cropTarget: CropTargetToken | null) => Promise<void>;
};

function fail(message: string, code = -32000): never {
  throw new CDPProtocolError(message, code);
}

function stopStreamTracks(stream: MediaStream): void {
  for (const track of stream.getTracks()) {
    track.stop();
  }
}

export class PageDomain {
  readonly #dom: DOMNodeResolver;
  #stream: MediaStream | null = null;
  #cropTarget: CropTargetToken | null = null;

  constructor(dom: DOMNodeResolver) {
    this.#dom = dom;
  }

  enable(): Record<string, never> {
    return {};
  }

  disable(): Record<string, never> {
    this.#stopStream();
    return {};
  }

  dispose(): void {
    this.#stopStream();
    this.#cropTarget = null;
  }

  async captureScreenshot(
    params?: CaptureScreenshotParams,
  ): Promise<CaptureScreenshotResult> {
    const { format = 'png', quality, clip } = params ?? {};
    if (!['png', 'jpeg', 'webp'].includes(format)) {
      fail(`Invalid screenshot format: ${String(format)}`, -32602);
    }
    if (
      quality !== undefined
      && !(typeof quality === 'number' && quality >= 0 && quality <= 100)
    ) {
      fail('quality must be between 0 and 100', -32602);
    }
    const clipScale = clip?.scale ?? 1;
    if (clip) {
      const { x, y, width, height } = clip;
      const isValidClip = [x, y, width, height, clipScale].every(
        Number.isFinite,
      )
        && width > 0
        && height > 0
        && clipScale > 0;
      if (!isValidClip) {
        fail('Invalid clip dimensions', -32602);
      }
    }

    const stream = await this.#getStream();
    const lynxView = this.#dom.lynxView;
    const doc = lynxView.ownerDocument;
    const overlaySelector = `[${CDP_OVERLAY_ATTRIBUTE}]`;
    const overlays = [
      ...doc.querySelectorAll<HTMLElement>(overlaySelector),
      ...(lynxView.shadowRoot?.querySelectorAll<HTMLElement>(overlaySelector)
        ?? []),
    ];
    const previousVisibility = overlays.map((overlay) => {
      const visibility = overlay.style.visibility;
      overlay.style.setProperty('visibility', 'hidden', 'important');
      return visibility;
    });

    const video = doc.createElement('video');
    try {
      video.muted = true;
      video.playsInline = true;
      video.autoplay = true;
      video.srcObject = stream;
      await this.#waitForFrame(video);

      const { videoWidth, videoHeight } = video;
      if (videoWidth <= 0 || videoHeight <= 0) {
        fail('Failed to capture non-empty video frame');
      }

      const win = doc.defaultView ?? window;
      const viewRect = lynxView.getBoundingClientRect();
      const scaleX = videoWidth / (viewRect.width || videoWidth);
      const scaleY = videoHeight / (viewRect.height || videoHeight);
      const dpr = clipScale * (win.devicePixelRatio || 1);

      let sourceRect: [number, number, number, number];
      let canvasWidth: number;
      let canvasHeight: number;
      if (clip) {
        const viewport = this.#dom.getContentViewport();
        const offsetX = viewport.left - viewRect.left;
        const offsetY = viewport.top - viewRect.top;
        sourceRect = [
          (offsetX + clip.x) * scaleX,
          (offsetY + clip.y) * scaleY,
          clip.width * scaleX,
          clip.height * scaleY,
        ];
        canvasWidth = Math.max(1, Math.round(clip.width * dpr));
        canvasHeight = Math.max(1, Math.round(clip.height * dpr));
      } else {
        sourceRect = [0, 0, videoWidth, videoHeight];
        canvasWidth = videoWidth;
        canvasHeight = videoHeight;
      }

      const canvas = doc.createElement('canvas');
      canvas.width = canvasWidth;
      canvas.height = canvasHeight;
      const ctx = canvas.getContext('2d') ?? fail('Failed to get 2D context');
      ctx.drawImage(video, ...sourceRect, 0, 0, canvas.width, canvas.height);

      const encoderQuality = format === 'png' || quality === undefined
        ? undefined
        : quality / 100;
      const dataUrl = canvas.toDataURL(`image/${format}`, encoderQuality);
      return { data: dataUrl.replace(/^data:[^;]+;base64,/, '') };
    } finally {
      video.pause();
      video.srcObject = null;
      overlays.forEach((overlay, index) => {
        overlay.style.visibility = previousVisibility[index]!;
      });
    }
  }

  #stopStream(): void {
    if (!this.#stream) return;
    stopStreamTracks(this.#stream);
    this.#stream = null;
  }

  async #getStream(): Promise<MediaStream> {
    if (this.#stream?.getVideoTracks()[0]?.readyState === 'live') {
      return this.#stream;
    }
    this.#stopStream();

    const getDisplayMedia = navigator.mediaDevices?.getDisplayMedia;
    if (!getDisplayMedia) {
      fail('Screen capture unavailable (getDisplayMedia missing)');
    }

    const cropTargetApi = (globalThis as { CropTarget?: CropTargetStatic })
      .CropTarget;
    if (!cropTargetApi || typeof cropTargetApi.fromElement !== 'function') {
      fail(
        'Region Capture (CropTarget.fromElement) is unavailable in this browser',
      );
    }

    const displayOptions = {
      video: { displaySurface: 'browser' },
      audio: false,
      preferCurrentTab: true,
      selfBrowserSurface: 'include',
    } as DisplayMediaStreamOptions;

    let stream: MediaStream;
    try {
      stream = await getDisplayMedia.call(
        navigator.mediaDevices,
        displayOptions,
      );
    } catch (error) {
      fail(
        `Screen capture failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    const videoTrack = stream.getVideoTracks()[0] as
      | CroppableVideoTrack
      | undefined;
    if (!videoTrack || typeof videoTrack.cropTo !== 'function') {
      stopStreamTracks(stream);
      fail(
        'Region Capture (MediaStreamTrack.cropTo) is unavailable on captured track',
      );
    }

    try {
      this.#cropTarget ??= await cropTargetApi.fromElement(this.#dom.lynxView);
      await videoTrack.cropTo(this.#cropTarget);
    } catch (error) {
      stopStreamTracks(stream);
      if (error instanceof CDPProtocolError) throw error;
      fail(
        `Region Capture failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    this.#stream = stream;
    const onTrackEnded = () => {
      if (this.#stream === stream) this.#stopStream();
    };
    stream.getVideoTracks().forEach((track) => {
      track.addEventListener('ended', onTrackEnded);
    });
    return stream;
  }

  async #waitForFrame(video: HTMLVideoElement): Promise<void> {
    if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
      await new Promise<void>((resolve, reject) => {
        const abortController = new AbortController();
        const listenerOptions = { signal: abortController.signal };
        const onReady = (event: Event) => {
          if (event.type === 'loadedmetadata' && video.readyState < 2) return;
          if (video.videoWidth > 0 && video.videoHeight > 0) {
            abortController.abort();
            resolve();
          }
        };
        for (const eventName of ['loadeddata', 'loadedmetadata', 'canplay']) {
          video.addEventListener(eventName, onReady, listenerOptions);
        }
        video.addEventListener('error', () => {
          abortController.abort();
          reject(new CDPProtocolError('Video decode failed', -32000));
        }, listenerOptions);
      });
    }

    await video.play().catch(() => {});

    const frameVideo = video as VideoWithFrameCallback;
    const requestFrame = frameVideo.requestVideoFrameCallback;
    if (
      'requestVideoFrameCallback' in video
      && typeof requestFrame === 'function'
    ) {
      await new Promise<void>((resolve) => {
        let frameHandle: number | undefined;
        const timeoutId = setTimeout(() => {
          if (frameHandle !== undefined) {
            frameVideo.cancelVideoFrameCallback?.(frameHandle);
          }
          resolve();
        }, 50);
        frameHandle = requestFrame.call(video, () => {
          clearTimeout(timeoutId);
          resolve();
        });
      });
    }
  }
}
