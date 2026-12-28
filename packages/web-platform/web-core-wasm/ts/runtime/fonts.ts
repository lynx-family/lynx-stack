// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The faces the engine lays text out in, shared by the document and every
// view's engine.
//
// The engine sees no system fonts: it shapes only with faces it is given as
// bytes. The page names each face once, with an alias and a URL or
// the bytes, and this module fetches it once, registers a `FontFace` under
// the alias in the document (so the text runs the applier draws, whose
// style names the alias, use the same file), and hands each instance the
// bytes for its engine before `start`. The engines of a page share one copy of
// them, found by the `ArrayBuffer` (`engine-instance.ts`), so a face gives the
// same one to every view. The first face added
// is the engine's default for the generic families.
//
// A card's own `@font-face` faces go the same way, but only once its text uses
// one: the engine names the `src` URLs, `cardFont` takes the first it can
// use, and both sides then hold one file under one alias. An alias belongs to
// a URL, so cards that name the same file share it, and the face stays for the
// page's lifetime. A WOFF or WOFF2 file is refused and a collection gives its
// first font (`font-file.ts`): a text drawn in a face the engine did not
// measure has its glyphs at the wrong places.
//
// So do the fonts a page's `fallbackFonts` callback answers with. Their alias
// belongs to the array the page resolved with, so a page that keeps its
// answer and gives it to each view has one `FontFace`.
//
// One font is the engine's own: the boxes it sets a character in that no font
// has. Its module holds the bytes and the alias, and the document gets a
// `FontFace` of them with the page's first instance, ahead of any text.
//
// An alias has one face, so the browser takes it whatever a text asks for, and
// what the `FontFace` declares decides something else. A declared stretch range
// lets a `wdth` axis be applied, and a normal style lets a slant be
// synthesized. The weight does both: Chrome clamps a `wght` axis to the
// declared range, and it synthesizes bold only for a face declared below 600.
// So a file with that axis is declared for every weight, and any other as the
// regular 400, whatever its own weight is. Which runs are emboldened the engine
// has decided, and each run's `font-synthesis` says so (`docs/ui-ops.md`,
// "Text").

import { lynxViewTag } from '../shared/lynx-view-tag.ts';
import { hasWeightAxis, sharedFontFile } from './font-file.ts';

/** One face the engine and the main thread share. */
export interface EngineFont {
  alias: string;
  bytes: ArrayBuffer;
}

const faces = new Map<string, Promise<EngineFont>>();
const cardFaces = new Map<string, Promise<EngineFont>>();

const fallbackFaces = new WeakMap<Uint8Array, Promise<EngineFont>>();
let fallbackCount = 0;

function bytesOf(source: string | URL | ArrayBuffer): Promise<ArrayBuffer> {
  if (source instanceof ArrayBuffer) return Promise.resolve(source);
  return fetch(source).then((response) => {
    if (!response.ok) {
      throw new Error(
        `the font ${String(source)} failed to load: ${String(response.status)}`,
      );
    }
    return response.arrayBuffer();
  });
}

async function register(alias: string, file: ArrayBuffer): Promise<EngineFont> {
  const bytes = sharedFontFile(file);
  const weight = hasWeightAxis(bytes) ? '1 1000' : '400';
  const fontFace = new FontFace(alias, bytes, {
    weight,
    stretch: '50% 200%',
    style: 'normal',
  });
  await fontFace.load();
  document.fonts.add(fontFace);
  return { alias, bytes };
}

let missingFace: FontFace | undefined;

/** Registers the engine's font for characters without a font in the document, once. */
export function registerMissingFont(alias: string, bytes: Uint8Array): void {
  if (missingFace !== undefined) return;
  missingFace = new FontFace(alias, bytes.slice(), {
    weight: '1 1000',
    stretch: '50% 200%',
    style: 'normal',
  });
  document.fonts.add(missingFace);
}

async function loadCardFace(url: string, alias: string): Promise<EngineFont> {
  return register(alias, await bytesOf(url));
}

/**
 * The first of an `@font-face` rule's `src` URLs (absolute) that loads,
 * registered under an alias of its own; `undefined` when none does.
 */
export async function cardFont(
  urls: readonly string[],
): Promise<EngineFont | undefined> {
  for (const url of urls) {
    try {
      let face = cardFaces.get(url);
      if (face === undefined) {
        face = loadCardFace(url, `lynx-card-font-${String(cardFaces.size)}`);
        cardFaces.set(url, face);
      }
      return await face;
    } catch (error) {
      console.warn(
        `the font ${url} of an @font-face rule was not used:`,
        error,
      );
    }
  }
  return undefined;
}

/**
 * The fonts a `fallbackFonts` callback answered with, each registered under an
 * alias of its own; one the browser or the engine cannot read is left out.
 */
export async function fallbackFonts(
  files: readonly Uint8Array[],
): Promise<EngineFont[]> {
  const loaded = await Promise.all(
    files.map(async (file) => {
      let face = fallbackFaces.get(file);
      if (face === undefined) {
        face = register(
          `lynx-fallback-font-${String(fallbackCount++)}`,
          file.slice().buffer,
        );
        fallbackFaces.set(file, face);
      }
      try {
        return await face;
      } catch (error) {
        console.warn('a font fallbackFonts answered with was not used:', error);
        return undefined;
      }
    }),
  );
  return loaded.filter((face) => face !== undefined);
}

/**
 * Adds a face under `alias` for every `LynxViewElement` started after this
 * call: fetched once, registered as a `FontFace`, and given to each
 * view's engine before its first layout. Adding an alias twice keeps the first.
 * Rejects for a WOFF or WOFF2 file; a collection gives its first font.
 *
 * A page must register fonts for the text it shows, here, with an `@font-face`
 * rule or through the view's `fallbackFonts`. Text no font covers is reported
 * to `console.error` and shown as boxes 1 em wide.
 */
export function addEngineFont(
  alias: string,
  source: string | URL | ArrayBuffer,
): Promise<void> {
  let face = faces.get(alias);
  if (face === undefined) {
    face = bytesOf(source).then((bytes) => register(alias, bytes));
    faces.set(alias, face);
  }
  return face.then(() => {});
}

/**
 * What `console.error` is given for text in `scripts` (ISO 15924 codes, `Zsye`
 * for `characters`, the emoji) that ended without a font.
 */
export function missingFontMessage(
  scripts: readonly string[],
  characters: string,
  bold: boolean,
): string {
  const named = characters === ''
    ? scripts.join(', ')
    : `${scripts.join(', ')} (${characters})`;
  return (
    `<${lynxViewTag}> no registered font covers the text in ${named} at weight ${
      bold ? '700' : '400'
    }: register one with addEngineFont or an @font-face rule whose source is a TrueType or OpenType file, or give the view a fallbackFonts callback that answers with one. `
    + 'Without it the text is shown as boxes, 1 em wide each.'
  );
}

/** Every face added so far, in the order added, once each has loaded. */
export function engineFonts(): Promise<EngineFont[]> {
  return Promise.all(faces.values());
}
