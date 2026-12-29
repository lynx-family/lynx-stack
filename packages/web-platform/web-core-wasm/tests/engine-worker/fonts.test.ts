// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Whose font faces the engine's Worker has (`ts/engine-worker/fonts.ts`), with a
// font set and a canvas that only record. That a face is measured as it is drawn
// is checked in Chrome by `scripts/text-width-check.ts`.

import { beforeEach, expect, it, rstest } from '@rstest/core';

import type * as Fonts from '../../ts/engine-worker/fonts.ts';

class Face {
  readonly loaded: Promise<this>;
  settle!: { load: () => void; fail: (error: unknown) => void };
  readonly family: string;

  constructor(family: string) {
    this.family = family;
    this.loaded = new Promise((resolve, reject) => {
      this.settle = {
        load: () => {
          resolve(this);
        },
        fail: reject,
      };
    });
  }

  load(): Promise<this> {
    return this.loaded;
  }
}

const context = {
  font: '',
  fontStretch: '',
  letterSpacing: '',
  direction: '',
  measured: [] as string[],
  measureText(text: string): { width: number } {
    this.measured.push(text);
    return { width: text.length };
  },
};

let fonts: typeof Fonts;
let faces: Set<Face>;
let posted: unknown[];

const settled = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 0));

/** An open card, and the families it is told about. */
function openCard(): { fonts: Fonts.CardFonts; told: string[] } {
  const told: string[] = [];
  return { fonts: new fonts.CardFonts((family) => told.push(family)), told };
}

beforeEach(async () => {
  faces = new Set();
  posted = [];
  context.measured = [];
  rstest.stubGlobal('FontFace', Face);
  rstest.stubGlobal(
    'OffscreenCanvas',
    class {
      getContext = (): typeof context => context;
    },
  );
  rstest.stubGlobal('self', {
    fonts: faces,
    postMessage: (message: unknown) => posted.push(message),
  });
  rstest.resetModules();
  fonts = await import('../../ts/engine-worker/fonts.ts');
});

it('shares a face between the cards that declare it', async () => {
  const one = openCard(), two = openCard();
  one.fonts.declareFace(7, 'Card', 'url("/a")', '700');
  two.fonts.declareFace(1, 'Card', 'url("/a")', '700');
  two.fonts.declareFace(2, 'Card', 'url("/b")');
  expect(faces.size).toBe(2);
  expect(posted).toEqual([
    {
      fontFace: {
        number: 1,
        family: 'Card',
        source: 'url("/a")',
        descriptors: { weight: '700' },
      },
    },
    {
      fontFace: {
        number: 2,
        family: 'Card',
        source: 'url("/b")',
        descriptors: {},
      },
    },
  ]);

  one.fonts.removeFace(7);
  expect(faces.size).toBe(2);
  two.fonts.removeFace(1);
  expect(faces.size).toBe(1);
  expect(posted.slice(2)).toEqual([{ fontFaceRemoved: 1 }]);
  await settled();
});

it('keeps the faces of a closed card for the next one', () => {
  const one = openCard();
  one.fonts.declareFace(1, 'Card', 'url("/a")');
  one.fonts.close();
  expect(faces.size).toBe(1);
  const two = openCard();
  two.fonts.declareFace(1, 'Card', 'url("/a")');
  expect(posted).toHaveLength(1);
  two.fonts.removeFace(1);
  expect(faces.size).toBe(0);
});

it('tells the other cards of a new face, and every open card of a loaded one', async () => {
  const one = openCard(), two = openCard(), closed = openCard();
  one.fonts.declareFace(1, 'Card', 'url("/a")');
  expect(two.told).toEqual([]);
  await settled();
  expect([one.told, two.told]).toEqual([[], ['Card']]);
  closed.fonts.close();
  for (const face of faces) face.settle.load();
  await settled();
  expect([one.told, two.told, closed.told]).toEqual([
    ['Card'],
    ['Card', 'Card'],
    ['Card'],
  ]);
});

it('gives the canvas another font once a face has changed', async () => {
  const card = openCard();
  const measure = (): string => {
    card.fonts.metrics('400 16px Card', 'normal', new Float32Array(3));
    return context.font;
  };
  const before = measure();
  expect(before.startsWith('400 16px Card, ')).toBe(true);
  expect(measure()).toBe(before);
  card.fonts.declareFace(1, 'Card', 'url("/a")');
  const declared = measure();
  for (const face of faces) face.settle.load();
  await settled();
  expect(new Set([before, declared, measure()]).size).toBe(3);
});

it('warns of a face that cannot be loaded and tells no card', async () => {
  const warn = rstest.spyOn(console, 'warn').mockImplementation(() =>
    undefined
  );
  const card = openCard();
  fonts.addPageFont({ family: 'Page', source: 'url("/p")', descriptors: {} });
  await settled();
  card.told.length = 0;
  for (const face of faces) face.settle.fail(new Error('no file'));
  await fonts.pageFontsSettled();
  await settled();
  expect(warn).toHaveBeenCalledTimes(1);
  expect(card.told).toEqual([]);
  expect(fonts.defaultFontFamily()).toBe('Page');
  warn.mockRestore();
});

it('measures each string by itself, with adjacent full-width marks apart', () => {
  const card = openCard();
  const advances = new Float32Array(3);
  card.fonts.advances(
    '400 16px Card',
    'normal',
    2,
    true,
    'ab。」c😀',
    new Uint32Array([2, 3, 2]),
    advances,
  );
  expect(context.measured).toEqual(['ab', '。\u2060」c', '😀']);
  expect([context.letterSpacing, context.direction]).toEqual(['2px', 'rtl']);
});
