// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The fonts of the page that its cards use, in the document's font set.
//
// A card's text may name any font the browser has. What the engine's Worker
// cannot see is a font of the page's CSS, since an `@font-face` rule belongs to
// a document. So a page registers such a font here, by its URL and its
// descriptors, and both the document and the Worker get a `FontFace` of it
// (`ts/engine-worker/fonts.ts`). The first one registered is also the font of
// card text that names no family, as web-core's cards inherit the page's
// `font-family`.
//
// The faces of a card's own `@font-face` rules come from the engine, by a
// message ahead of the first flush that names one (`addCardFace`). The document
// loads the file by itself when it draws the text, from the browser's cache.
//
// A card starts once the fonts registered so far have loaded or failed, so that
// its first screen is laid out in them. A font registered later lays the open
// cards out again when it has loaded.

import type { CardFontFace, FontFaceData } from './protocol.ts';

const faces = new Map<string, Promise<FontFace>>();
const cardFaces = new Map<number, FontFace>();
const added: FontFaceData[] = [];

/** What takes each font to the engine's Worker. */
let send: ((font: FontFaceData) => void) | undefined;

/** Gives `take` every font registered so far, and each later one. */
export function onPageFont(take: (font: FontFaceData) => void): void {
  send = take;
  for (const font of added) take(font);
}

/**
 * Registers a font for the text of cards: in the document, and with the engine
 * that measures the text. A font of the page's own CSS needs it too, since the
 * engine does not see the page's `@font-face` rules. A system font needs no
 * registration, nor does one of a card's `@font-face` rule.
 *
 * `source` is the URL of the file, in any format the browser reads, relative to
 * the document's base URL. The font of the first call is also the one of text
 * that names no family, in the views that start after it. The same font given
 * twice is registered once. Rejects when the file cannot be used; the text is
 * then drawn in the next family of its list.
 *
 * @example
 * ```ts
 * await addEngineFont('Noto Sans SC', '/fonts/noto.woff2', { weight: '100 900' });
 * ```
 */
export async function addEngineFont(
  family: string,
  source: string | URL,
  descriptors: FontFaceDescriptors = {},
): Promise<void> {
  const url = new URL(source, document.baseURI).href;
  const font: FontFaceData = {
    family,
    source: `url(${JSON.stringify(url)})`,
    descriptors,
  };
  const key = JSON.stringify(font);
  let loading = faces.get(key);
  if (loading === undefined) {
    const face = new FontFace(family, font.source, descriptors);
    document.fonts.add(face);
    loading = face.load();
    faces.set(key, loading);
    added.push(font);
    send?.(font);
  }
  await loading;
}

/** Settles once each font registered so far has loaded or failed. */
export async function pageFontsSettled(): Promise<void> {
  await Promise.allSettled(faces.values());
}

/** Takes a face of a card's `@font-face` rule. */
export function addCardFace(
  { number, family, source, descriptors }: CardFontFace,
): void {
  const face = new FontFace(family, source, descriptors);
  cardFaces.set(number, face);
  document.fonts.add(face);
}

export function removeCardFace(number: number): void {
  const face = cardFaces.get(number);
  cardFaces.delete(number);
  if (face !== undefined) document.fonts.delete(face);
}
