// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The engine's WebAssembly module in a test on Node: the glue and the module
// `pnpm turbo build` leaves in `binary/engine/`, instantiated once for the test
// file.
//
// In the engine's Worker a canvas measures the text. Node has none, and the
// widths of a real font would make the results depend on the machine. So
// every UTF-16 unit is 10 px wide here and every font has the same height,
// whatever the family and the size are.
//
// The glue is imported by URL, so that the test's bundler leaves it and its
// reference to the `.wasm` file alone.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import type { Engine, FontHost } from '../../ts/engine/web_core_wasm.js';

export const CHARACTER_WIDTH = 10;
export const ASCENT = 12;
export const DESCENT = 4;
const X_HEIGHT = 6;

const directory = path.resolve(import.meta.dirname, '../../binary/engine');
const glue = await import(
  /* webpackIgnore: true */ pathToFileURL(
    path.join(directory, 'web_core_wasm.js'),
  ).href
) as typeof import('../../ts/engine/web_core_wasm.js');
glue.initSync({
  module: readFileSync(path.join(directory, 'web_core_wasm_bg.wasm')),
});

const fonts: FontHost = {
  advances(_font, _stretch, _letterSpacing, _rtl, _text, lengths, advances) {
    lengths.forEach((length, index) => {
      advances[index] = length * CHARACTER_WIDTH;
    });
  },
  metrics(_font, _stretch, metrics) {
    metrics.set([ASCENT, DESCENT, X_HEIGHT]);
  },
  declareFace() {},
  removeFace() {},
};

/** An engine whose view is `width` by `height` CSS px, with one device pixel a CSS px. */
export function createEngine(width: number, height: number): Engine {
  return new glue.Engine(width, height, 1, false, fonts);
}
