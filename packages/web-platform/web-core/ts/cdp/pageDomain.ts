// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  CDP_OVERLAY_ATTRIBUTE,
  CDPProtocolError,
  type CaptureScreenshotParams,
  type CaptureScreenshotResult,
  type DOMNodeResolver,
  type EmptyResult,
} from './types.js';

interface CropTargetToken {
  readonly __brand?: unique symbol;
}

interface CropTargetStatic {
  fromElement(element: Element): Promise<CropTargetToken>;
}

type CroppableVideoTrack = MediaStreamTrack & {
  cropTo?: (cropTarget: CropTargetToken | null) => Promise<void>;
};

function fail(message: string): never {
  throw new CDPProtocolError(message, -32000);
}

function stopStreamTracks(stream: MediaStream): void {
  for (const track of stream.getTracks()) {
    track.stop();
  }
}

export class PageDomain {
  readonly #dom: DOMNodeResolver;
  #stream: MediaStream | null = null;
  #streamPromise: Promise<MediaStream> | null = null;
  #cropTarget: CropTargetToken | null = null;
  #streamGeneration = 0;
  #disposed = false;

  constructor(dom: DOMNodeResolver) {
    this.#dom = dom;
  }

  enable(): EmptyResult {
    return {};
  }

  disable(): EmptyResult {
    this.#stopStream();
    return {};
  }

  dispose(): void {
    this.#disposed = true;
    this.#stopStream();
    this.#cropTarget = null;
  }

  async captureScreenshot(
    params?: CaptureScreenshotParams,
  ): Promise<CaptureScreenshotResult> {
    const { format = 'png', quality, clip } = params ?? {};
    const clipScale = clip?.scale ?? 1;

    const stream = await this.#getStream();
    const lynxView = this.#dom.lynxView;
    const overlays = [
      ...document.querySelectorAll<HTMLElement | SVGElement>(
        `[${CDP_OVERLAY_ATTRIBUTE}]`,
      ),
    ];
    const previousVisibility = overlays.map((overlay) => {
      const visibility = overlay.style.visibility;
      overlay.style.setProperty('visibility', 'hidden', 'important');
      return visibility;
    });

    const video = document.createElement('video');
    try {
      video.muted = true;
      video.playsInline = true;
      video.autoplay = true;
      video.srcObject = stream;
      await this.#waitForFrame(video);
      if (this.#disposed) {
        fail('Session disposed');
      }

      const { videoWidth, videoHeight } = video;
      if (videoWidth <= 0 || videoHeight <= 0) {
        fail('Failed to capture non-empty video frame');
      }

      const viewRect = lynxView.getBoundingClientRect();
      const scaleX = viewRect.width > 0 ? videoWidth / viewRect.width : 1;
      const scaleY = viewRect.height > 0 ? videoHeight / viewRect.height : 1;
      const dpr = clipScale * (window.devicePixelRatio || 1);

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

      const canvas = document.createElement('canvas');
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
    this.#streamGeneration += 1;
    this.#streamPromise = null;
    if (!this.#stream) return;
    stopStreamTracks(this.#stream);
    this.#stream = null;
  }

  async #getStream(): Promise<MediaStream> {
    if (this.#disposed) {
      fail('Session disposed');
    }
    if (this.#stream?.getVideoTracks()[0]?.readyState === 'live') {
      return this.#stream;
    }
    if (this.#streamPromise) {
      return this.#streamPromise;
    }
    if (this.#stream) {
      stopStreamTracks(this.#stream);
      this.#stream = null;
    }

    const generation = ++this.#streamGeneration;
    const pending = this.#acquireStream(generation).finally(() => {
      if (this.#streamPromise === pending) {
        this.#streamPromise = null;
      }
    });
    this.#streamPromise = pending;
    return pending;
  }

  async #acquireStream(generation: number): Promise<MediaStream> {
    const abortIfStale = (stream: MediaStream): void => {
      if (!this.#disposed && generation === this.#streamGeneration) return;
      stopStreamTracks(stream);
      fail(this.#disposed ? 'Session disposed' : 'Page domain disabled');
    };

    const getDisplayMedia = navigator.mediaDevices?.getDisplayMedia;
    if (!getDisplayMedia) {
      fail('Screen capture unavailable (getDisplayMedia missing)');
    }

    const cropTargetApi = (globalThis as { CropTarget?: CropTargetStatic })
      .CropTarget;
    if (!cropTargetApi) {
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
    abortIfStale(stream);

    const videoTrack = stream.getVideoTracks()[0] as
      | CroppableVideoTrack
      | undefined;
    if (!videoTrack?.cropTo) {
      stopStreamTracks(stream);
      fail(
        'Region Capture (MediaStreamTrack.cropTo) is unavailable on captured track',
      );
    }

    try {
      const cropTarget = this.#cropTarget
        ?? (await cropTargetApi.fromElement(this.#dom.lynxView));
      await videoTrack.cropTo(cropTarget);
      abortIfStale(stream);
      this.#cropTarget = cropTarget;
    } catch (error) {
      stopStreamTracks(stream);
      if (error instanceof CDPProtocolError) {
        throw error;
      }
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
        const controller = new AbortController();
        const options = { signal: controller.signal };
        video.addEventListener('loadeddata', () => {
          controller.abort();
          resolve();
        }, options);
        video.addEventListener('error', () => {
          controller.abort();
          reject(new CDPProtocolError('Video decode failed', -32000));
        }, options);
      });
    }

    await video.play().catch(() => {});

    await new Promise<void>((resolve) => {
      let frameHandle = 0;
      const timeoutId = setTimeout(() => {
        video.cancelVideoFrameCallback(frameHandle);
        resolve();
      }, 50);
      frameHandle = video.requestVideoFrameCallback(() => {
        clearTimeout(timeoutId);
        resolve();
      });
    });
  }
}
