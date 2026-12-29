// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The Page domain: a screenshot of the view, as web-core's entry takes one. A
// page cannot read its own pixels, so the tab is captured
// (`getDisplayMedia`, for which the browser asks the person) and the capture is
// cropped to the `LynxViewElement` (Region Capture).
//
// The capture is kept for the next screenshot, so the person is asked once. It
// ends with `Page.disable`, with the session, and when the person ends it.
// Screenshots are taken one after another: each hides the highlights while its
// picture is taken and shows them again, which two at once would undo for each
// other. One that was asked for before the domain was disabled fails, and a
// capture granted after that is stopped at once.

import {
  checkNumber,
  checkObject,
  fail,
  invalid,
} from '../shared/cdp-params.ts';
import { contentBox } from './box-model.ts';
import {
  type CaptureScreenshotParams,
  type CaptureScreenshotResult,
  CDP_OVERLAY_ATTRIBUTE,
  CDPProtocolError,
  type EmptyResult,
} from './types.ts';

type CropTarget = object;

interface CroppableTrack extends MediaStreamTrack {
  cropTo?(target: CropTarget): Promise<void>;
}

const FORMATS = ['png', 'jpeg', 'webp'];
/** How long a capture may send no picture because nothing on the page changed, in ms. */
const STILL_MS = 50;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function check({ format, quality, clip }: CaptureScreenshotParams): void {
  if (format !== undefined && !FORMATS.includes(format)) {
    invalid(`Invalid parameters: format must be one of ${FORMATS.join(', ')}`);
  }
  if (quality !== undefined) checkNumber(quality, 'quality');
  if (clip === undefined) return;
  checkObject(clip, 'clip');
  for (const side of ['x', 'y', 'width', 'height'] as const) {
    checkNumber(clip[side], `clip.${side}`);
  }
  if (clip.scale !== undefined) checkNumber(clip.scale, 'clip.scale');
}

/** Hides the highlights on the page and answers what shows them again. */
function hideHighlights(): () => void {
  const shown = Array.from(
    document.querySelectorAll<SVGElement>(`[${CDP_OVERLAY_ATTRIBUTE}]`),
    (element) => ({ element, before: element.style.visibility }),
  );
  for (const { element } of shown) element.style.visibility = 'hidden';
  return () => {
    for (const { element, before } of shown) element.style.visibility = before;
  };
}

/** Settles once `video` shows a picture the browser made after the call; rejects when `signal` aborts or the capture ends, since no picture comes then. */
async function nextPicture(
  video: HTMLVideoElement,
  track: MediaStreamTrack,
  signal: AbortSignal,
): Promise<void> {
  const settled = new AbortController();
  const once = { once: true, signal: settled.signal };
  const picture = async (): Promise<void> => {
    await video.play();
    await new Promise<void>((resolve) => {
      const still = setTimeout(resolve, STILL_MS);
      video.requestVideoFrameCallback(() => {
        clearTimeout(still);
        resolve();
      });
    });
  };
  const ended = new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => {
      reject(signal.reason as CDPProtocolError);
    }, once);
    track.addEventListener('ended', () => {
      reject(new CDPProtocolError('Screen capture ended'));
    }, once);
  });
  try {
    await Promise.race([picture(), ended]);
  } finally {
    settled.abort();
  }
}

export class PageDomain {
  readonly #view: HTMLElement;
  #track: CroppableTrack | undefined;
  #last: Promise<unknown> = Promise.resolve();
  /** Aborts the screenshots asked for so far with the error they reject with. */
  #period = new AbortController();

  constructor(view: HTMLElement) {
    this.#view = view;
  }

  enable(): EmptyResult {
    return {};
  }

  disable(): EmptyResult {
    this.#end('Page domain disabled');
    return {};
  }

  dispose(): void {
    this.#end('Session disposed');
  }

  captureScreenshot(
    params: CaptureScreenshotParams,
  ): Promise<CaptureScreenshotResult> {
    check(params);
    const { signal } = this.#period;
    const shot = this.#last.then(async () => {
      signal.throwIfAborted();
      const track = this.#track?.readyState === 'live'
        ? this.#track
        : await this.#capture(signal);
      return { data: await this.#picture(track, params, signal) };
    });
    this.#last = shot.catch(() => undefined);
    return shot;
  }

  #end(reason: string): void {
    this.#period.abort(new CDPProtocolError(reason));
    this.#period = new AbortController();
    this.#track?.stop();
    this.#track = undefined;
  }

  async #capture(signal: AbortSignal): Promise<CroppableTrack> {
    const { mediaDevices } = navigator as { mediaDevices?: MediaDevices };
    if (mediaDevices?.getDisplayMedia === undefined) {
      return fail('Screen capture unavailable (getDisplayMedia missing)');
    }
    const { CropTarget } = globalThis as {
      CropTarget?: { fromElement(element: Element): Promise<CropTarget> };
    };
    if (CropTarget === undefined) {
      return fail('Region Capture unavailable (CropTarget missing)');
    }
    const options = {
      video: { displaySurface: 'browser' },
      audio: false,
      preferCurrentTab: true,
      selfBrowserSurface: 'include',
    };
    const stream = await mediaDevices.getDisplayMedia(options).catch((
      error: unknown,
    ) => fail(`Screen capture failed: ${messageOf(error)}`));
    const track = stream.getVideoTracks()[0] as CroppableTrack | undefined;
    try {
      signal.throwIfAborted();
      if (track?.cropTo === undefined) {
        return fail('Region Capture unavailable (cropTo missing)');
      }
      await track.cropTo(await CropTarget.fromElement(this.#view)).catch((
        error: unknown,
      ) => fail(`Region Capture failed: ${messageOf(error)}`));
      signal.throwIfAborted();
    } catch (error) {
      for (const each of stream.getTracks()) each.stop();
      throw error;
    }
    this.#track = track;
    return track;
  }

  async #picture(
    track: MediaStreamTrack,
    { format = 'png', quality, clip }: CaptureScreenshotParams,
    signal: AbortSignal,
  ): Promise<string> {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    const show = hideHighlights();
    try {
      video.srcObject = new MediaStream([track]);
      await nextPicture(video, track, signal);
      const { videoWidth, videoHeight } = video;
      if (videoWidth === 0 || videoHeight === 0) {
        fail('Screen capture failed: the picture is empty');
      }
      const canvas = document.createElement('canvas');
      const context = canvas.getContext('2d')
        ?? fail('Screen capture failed: no 2D context');
      if (clip === undefined) {
        canvas.width = videoWidth;
        canvas.height = videoHeight;
        context.drawImage(video, 0, 0);
      } else {
        // The picture is of the view's border box, the clip from its content box.
        const rect = this.#view.getBoundingClientRect();
        const { left, top } = contentBox(this.#view);
        const across = videoWidth / rect.width;
        const down = videoHeight / rect.height;
        const scale = (clip.scale ?? 1) * globalThis.devicePixelRatio;
        canvas.width = Math.max(1, Math.round(clip.width * scale));
        canvas.height = Math.max(1, Math.round(clip.height * scale));
        context.drawImage(
          video,
          (left - rect.left + clip.x) * across,
          (top - rect.top + clip.y) * down,
          clip.width * across,
          clip.height * down,
          0,
          0,
          canvas.width,
          canvas.height,
        );
      }
      const url = canvas.toDataURL(
        `image/${format}`,
        quality === undefined ? undefined : quality / 100,
      );
      return url.slice(url.indexOf(',') + 1);
    } finally {
      video.srcObject = null;
      show();
    }
  }
}
