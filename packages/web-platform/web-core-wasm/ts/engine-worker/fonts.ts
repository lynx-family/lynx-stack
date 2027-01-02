// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The fonts of the engine's Worker: the canvas every engine measures its text
// with, and the faces of the page and of the cards.
//
// The browser measures and the browser draws, so a text has the widths it was
// laid out with as long as both know the same faces. System fonts and the
// generic families are the same in a Worker and in a document. An `@font-face`
// face is not: a document's CSS does not reach a Worker. So a face is a
// `FontFace` in both font sets. One of the page comes with a message
// (`addPageFont`), and one of a card's rules is read by its engine, which
// declares it here (`CardFonts.declareFace`), and the document is told of it.
//
// A face of a rule loads as a face of a style sheet does, when a character it
// covers is first measured. Until then a text has the widths of the next family,
// in the canvas and on the page. When its file has come, every open card is
// told the name of the family (`changed`), and its engine asks again for what it
// measured in it. The answer comes in a later task: an engine is in the middle of
// a call when it measures or declares.
//
// Chrome keeps the faces a font of a canvas was drawn with. After a load the
// same description still answers the old widths, also on another canvas. So the
// list of families that the canvas gets ends with a name that no font has, and
// that name is a new one after each change of a face.
//
// A canvas shapes text word by word unless its `textRendering` asks for
// legibility, and then a pair of a letter and a space has no kerning. An element
// always has it. Some fonts keep such pairs in a table for which the canvas makes
// no exception, so a text in one of those may be measured a little too wide.
//
// A canvas also halves the space of two full-width marks next to each other, in
// some fonts and not in others. The text a card draws has
// `text-spacing-trim: space-all` (`ts/engine-layout.ts`), which halves nothing,
// so a word joiner, which has no width, keeps such marks apart in the canvas.
//
// A face belongs to the page. Cards that declare the same face share it, it
// stays when they are closed, and it goes when a card takes its rule away and no
// other open card has it. Two cards that give one family name to different files
// get both faces, of which the browser takes the later one, as in one document.

import type { FontHost } from '../engine/web_core_wasm.js';
import type { EngineToPage, FontFaceData } from '../runtime/protocol.js';

interface CardFace {
  number: number;
  face: FontFace;
  /** How many rules of open cards declare it. */
  rules: number;
}

const scope = self as unknown as DedicatedWorkerGlobalScope;
const context = new OffscreenCanvas(1, 1).getContext('2d')!;

context.textRendering = 'optimizeLegibility';

/** Fast pre-check before running the adjacent-fullwidth-marks lookaround regex. */
const HAS_FULLWIDTH_MARK = /[\u2018-\u201d\u3000-\u303f\u30fb\uff00-\uffef]/;
/** The places between two marks a canvas would set closer. */
const BETWEEN_MARKS =
  /(?<=[\u2018-\u201d\u3000-\u303f\u30fb\uff00-\uffef])(?=[\u2018-\u201d\u3000-\u303f\u30fb\uff00-\uffef])/g;
const WORD_JOINER = '\u2060';

const MAX_FONT_BUCKETS = 64;
const MAX_SEGMENTS_PER_BUCKET = 4096;

const open = new Set<CardFonts>();
const cardFaces = new Map<string, CardFace>();
const pageFaces: FontFace[] = [];
let faceNumber = 0;
let generation = 0;

let activeFont = '';
let activeStretch = '';
let activeGeneration = -1;
let activeLetterSpacing = Number.NaN;
let activeRtl: boolean | undefined;

let cacheGeneration = -1;
const metricCache = new Map<string, [number, number, number]>();
const advanceCache = new Map<string, Map<string, number>>();

function ensureCacheGeneration(): void {
  if (cacheGeneration !== generation) {
    cacheGeneration = generation;
    metricCache.clear();
    advanceCache.clear();
  }
}

function changed(family: string, except?: CardFonts): void {
  generation += 1;
  queueMicrotask(() => {
    for (const fonts of open) if (fonts !== except) fonts.changed(family);
  });
}

function add(
  { family, source, descriptors }: FontFaceData,
  declaring?: CardFonts,
): FontFace {
  const face = new FontFace(family, source, descriptors);
  scope.fonts.add(face);
  face.loaded.then(
    () => {
      changed(family);
    },
    (error: unknown) => {
      console.warn(`a face of the font family ${family} was not used:`, error);
    },
  );
  changed(family, declaring);
  return face;
}

/** Takes a font the page registered, and loads it. */
export function addPageFont(font: FontFaceData): void {
  const face = add(font);
  pageFaces.push(face);
  void face.load().catch(() => undefined);
}

/** Settles once each font the page has registered has loaded or failed. */
export async function pageFontsSettled(): Promise<void> {
  await Promise.allSettled(pageFaces.map((face) => face.loaded));
}

function select(font: string, stretch: string): void {
  if (
    activeFont !== font
    || activeGeneration !== generation
  ) {
    activeFont = font;
    activeGeneration = generation;
    context.font = `${font}, "lynx-fonts-${String(generation)}"`;
  }
  if (activeStretch !== stretch) {
    activeStretch = stretch;
    context.fontStretch = stretch as CanvasFontStretch;
  }
}

/** What one engine measures with and declares its card's faces to. */
export class CardFonts implements FontHost {
  /** Tells the card that what was measured in `family` may be another width now. */
  readonly changed: (family: string) => void;
  /** The keys of the faces of the card's rules, by the engine's number. */
  readonly #faces = new Map<number, string>();

  constructor(changed: (family: string) => void) {
    this.changed = changed;
    open.add(this);
  }

  advances(
    font: string,
    stretch: string,
    letterSpacing: number,
    rtl: boolean,
    text: string,
    lengths: Uint32Array,
    advances: Float32Array,
  ): void {
    ensureCacheGeneration();
    const bucketKey = `${font}\0${stretch}\0${String(letterSpacing)}\0${
      rtl ? '1' : '0'
    }`;
    let bucket = advanceCache.get(bucketKey);
    if (bucket === undefined) {
      if (advanceCache.size >= MAX_FONT_BUCKETS) advanceCache.clear();
      bucket = new Map();
      advanceCache.set(bucketKey, bucket);
    }

    const mayHaveMarks = HAS_FULLWIDTH_MARK.test(text);
    let contextSelected = false;
    let start = 0;
    const count = lengths.length;
    for (let index = 0; index < count; index += 1) {
      const length = lengths[index]!;
      const raw = count === 1 && start === 0 && length === text.length
        ? text
        : text.slice(start, start + length);
      start += length;
      const string = mayHaveMarks
        ? raw.replace(BETWEEN_MARKS, WORD_JOINER)
        : raw;
      let width = bucket.get(string);
      if (width === undefined) {
        if (!contextSelected) {
          contextSelected = true;
          select(font, stretch);
          if (activeLetterSpacing !== letterSpacing) {
            activeLetterSpacing = letterSpacing;
            context.letterSpacing = `${String(letterSpacing)}px`;
          }
          if (activeRtl !== rtl) {
            activeRtl = rtl;
            context.direction = rtl ? 'rtl' : 'ltr';
          }
        }
        width = context.measureText(string).width;
        if (bucket.size < MAX_SEGMENTS_PER_BUCKET) {
          bucket.set(string, width);
        }
      }
      advances[index] = width;
    }
  }

  metrics(font: string, stretch: string, metrics: Float32Array): void {
    ensureCacheGeneration();
    const key = `${font}\0${stretch}`;
    let cached = metricCache.get(key);
    if (cached === undefined) {
      select(font, stretch);
      if (activeLetterSpacing !== 0) {
        activeLetterSpacing = 0;
        context.letterSpacing = '0px';
      }
      const measured = context.measureText('x');
      cached = [
        Math.round(measured.fontBoundingBoxAscent),
        Math.round(measured.fontBoundingBoxDescent),
        measured.actualBoundingBoxAscent,
      ];
      if (metricCache.size >= MAX_FONT_BUCKETS) metricCache.clear();
      metricCache.set(key, cached);
    }
    metrics[0] = cached[0];
    metrics[1] = cached[1];
    metrics[2] = cached[2];
  }

  declareFace(
    number: number,
    family: string,
    source: string,
    weight?: string,
    style?: string,
    stretch?: string,
    unicodeRange?: string,
  ): void {
    const descriptors: FontFaceDescriptors = {
      ...(weight !== undefined && { weight }),
      ...(style !== undefined && { style }),
      ...(stretch !== undefined && { stretch }),
      ...(unicodeRange !== undefined && { unicodeRange }),
    };
    const data: FontFaceData = { family, source, descriptors };
    const key = JSON.stringify(data);
    this.#faces.set(number, key);
    const known = cardFaces.get(key);
    if (known !== undefined) {
      known.rules += 1;
      return;
    }
    faceNumber += 1;
    cardFaces.set(key, {
      number: faceNumber,
      face: add(data, this),
      rules: 1,
    });
    scope.postMessage(
      { fontFace: { number: faceNumber, ...data } } satisfies EngineToPage,
    );
  }

  removeFace(number: number): void {
    const key = this.#faces.get(number)!;
    this.#faces.delete(number);
    const { number: ofPage, face, rules } = cardFaces.get(key)!;
    cardFaces.get(key)!.rules = rules - 1;
    if (rules > 1) return;
    cardFaces.delete(key);
    scope.fonts.delete(face);
    scope.postMessage({ fontFaceRemoved: ofPage } satisfies EngineToPage);
    changed((JSON.parse(key) as FontFaceData).family, this);
  }

  /** The card is closed. Its faces stay. */
  close(): void {
    open.delete(this);
    for (const key of this.#faces.values()) cardFaces.get(key)!.rules -= 1;
    this.#faces.clear();
  }
}
