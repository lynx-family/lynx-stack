// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The pictures of one `LynxViewElement`: loads what the engine's `image` and
// `svg` components want, answers them, and draws them in `<img>` elements.
//
// The engine decides which source a box shows
// (`web-core-engine/src/lynx/image_sources.rs`: the placeholder until the
// source is ready) and lays the box out by the natural sizes reported here. It
// speaks in the names a card wrote, so a URL is resolved here once, by the
// view's `resolveResource`, and the loader and every `<img>` use that one
// result.
//
// Engine to main thread, as ops (`docs/ui-ops.md`, "Pictures"):
// - `LoadPicture`: the document wants `source` (`take_wanted_images`, no
//   markup) or has new inline markup (`take_document_requests`: its synthetic
//   name, and the text itself), once per name and before the op that first
//   shows it. The engine parses no markup: the browser does, and answers as for
//   a URL. `crossorigin` and `referrerpolicy` are those of the element that
//   named it; an `<img>` has its own, and reuses what was loaded where they
//   are the same.
// - `ForgetPicture`: markup the document no longer knows. A card that redraws
//   an `svg` by its `content` would otherwise collect every version. A URL is
//   never forgotten, as the document keeps it too.
// - `SetPicture`: what a node shows, a source or none (`show`).
// Main thread to engine: `pictureEvent`, one `PictureEvent`, which
// `Components::apply_image_events` takes. The engine is told of no animated
// file: the browser plays one by itself, and says nothing of its loops.
// `ready` follows `loaded` once `decode()` settled, so a placeholder stays
// until its source can be drawn.
//
// The `Image` that loaded a source is held until an `<img>` has loaded the
// same URL: the document reuses the held one's data without a second
// request, also for a response marked `no-store`, and the swap is made
// without an empty frame.

import type { PictureRequest } from '../ops.ts';
import type { PictureEvent } from './protocol.ts';

interface Picture {
  url: string;
  /** The element that loads the source, until a drawn one has it. */
  loader: HTMLImageElement | undefined;
}

export class PictureLoader {
  readonly #resolve: (source: string) => string;
  readonly #report: (event: PictureEvent) => void;
  readonly #pictures = new Map<string, Picture>();

  /** `resolve` is the view's `resolveResource`, or the identity. */
  constructor(
    resolve: (source: string) => string,
    report: (event: PictureEvent) => void,
  ) {
    this.#resolve = resolve;
    this.#report = report;
  }

  /** Loads `source`; its `markup` is the SVG text a synthetic name stands for. */
  load(
    source: string,
    { markup, crossorigin, referrerpolicy }: PictureRequest,
  ): void {
    this.forget(source);
    const loader = new Image();
    if (crossorigin !== null) loader.crossOrigin = crossorigin;
    if (referrerpolicy !== null) loader.referrerPolicy = referrerpolicy;
    const url = markup === null
      ? this.#resolve(source)
      : `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
    const picture: Picture = { url, loader };
    this.#pictures.set(source, picture);
    const current = (): boolean => this.#pictures.get(source) === picture;
    const settled = (): void => {
      if (current()) this.#report({ kind: 'ready', source });
    };
    loader.onload = () => {
      loader.onload = loader.onerror = null;
      this.#report({
        kind: 'loaded',
        source,
        width: loader.naturalWidth,
        height: loader.naturalHeight,
      });
      // A loaded file that does not decode is still what the browser draws.
      loader.decode().then(settled, settled);
    };
    loader.onerror = () => {
      loader.onload = loader.onerror = null;
      picture.loader = undefined;
      this.#report({ kind: 'failed', source });
    };
    loader.src = url;
  }

  /** Makes `element` show `source`, or nothing. */
  show(element: HTMLImageElement, source: string | null): void {
    if (source === null) {
      element.removeAttribute('src');
      return;
    }
    const picture = this.#pictures.get(source);
    if (picture === undefined) {
      throw new Error(`picture ${source} is shown before it is loaded`);
    }
    const { url, loader } = picture;
    if (loader !== undefined) {
      const release = (): void => {
        if (picture.loader === loader) picture.loader = undefined;
      };
      const shown = (): void => {
        // Not before its own `decode()` has settled, which `ready` waits for.
        if (element.getAttribute('src') === url) {
          loader.decode().then(release, release);
        }
      };
      element.addEventListener('load', shown, { once: true, passive: true });
    }
    element.setAttribute('src', url);
  }

  forget(source: string): void {
    const loader = this.#pictures.get(source)?.loader;
    this.#pictures.delete(source);
    if (loader === undefined) return;
    loader.onload = loader.onerror = null;
    // Ends a request still under way.
    loader.removeAttribute('src');
  }

  dispose(): void {
    for (const source of [...this.#pictures.keys()]) this.forget(source);
  }
}
