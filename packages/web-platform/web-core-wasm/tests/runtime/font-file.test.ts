// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// `ts/runtime/font-file.ts` over a collection made here from two of the
// repository's fonts: the first font alone, table by table; the refusal of the
// formats the engine cannot read; whether a font has a `wght` axis, over
// tables written here; and the checked-in `missing-font.ttf`, which is what
// `scripts/missing-font.ts` writes.

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { expect, test } from '@rstest/core';

import { hasWeightAxis, sharedFontFile } from '../../ts/runtime/font-file.ts';
import { missingFont, missingFontPath } from '../../scripts/missing-font.ts';

const font = (name: string): Uint8Array<ArrayBuffer> =>
  new Uint8Array(
    readFileSync(
      path.join(
        import.meta.dirname,
        '../../../web-core-engine/tests/fixtures',
        name,
      ),
    ),
  );

function tables(file: ArrayBuffer, directory = 0): Map<string, string> {
  const view = new DataView(file);
  return new Map(
    Array.from({ length: view.getUint16(directory + 4) }, (_, index) => {
      const record = directory + 12 + index * 16;
      const bytes = Buffer.from(
        file,
        view.getUint32(record + 8),
        view.getUint32(record + 12),
      );
      return [
        Buffer.from(file, record, 4).toString('latin1'),
        bytes.toString('base64'),
      ];
    }),
  );
}

function collection(fonts: Uint8Array<ArrayBuffer>[]): ArrayBuffer {
  const header = 12 + 4 * fonts.length;
  const output = new Uint8Array(
    fonts.reduce((size, file) => size + Math.ceil(file.length / 4) * 4, header),
  );
  const view = new DataView(output.buffer);
  view.setUint32(0, 0x74746366);
  view.setUint32(4, 0x00010000);
  view.setUint32(8, fonts.length);
  let at = header;
  fonts.forEach((file, index) => {
    view.setUint32(12 + 4 * index, at);
    output.set(file, at);
    const count = view.getUint16(at + 4);
    for (let record = at + 12; record < at + 12 + count * 16; record += 16) {
      view.setUint32(record + 8, view.getUint32(record + 8) + at);
    }
    at += Math.ceil(file.length / 4) * 4;
  });
  return output.buffer;
}

test('a collection gives its first font as a file of its own', () => {
  const [ahem, roboto] = [font('Ahem.ttf'), font('Roboto-Regular.ttf')];
  const own = sharedFontFile(collection([ahem, roboto]));
  expect(tables(own)).toStrictEqual(tables(ahem.buffer));
  expect(own.byteLength).toBeLessThan(ahem.length + 4 * tables(own).size);
});

test('a single font is used as it is', () => {
  const { buffer } = font('Ahem.ttf');
  expect(sharedFontFile(buffer)).toBe(buffer);
});

test('a WOFF or WOFF2 file is refused', () => {
  for (const signature of ['wOFF', 'wOF2']) {
    expect(() => sharedFontFile(new TextEncoder().encode(signature).buffer))
      .toThrow(/reads no WOFF or WOFF2 file/);
  }
});

test('a wght axis is found in the fvar table alone', () => {
  const variable = (...axes: string[]): ArrayBuffer => {
    const file = new Uint8Array(12 + 16 + 16 + 20 * axes.length);
    const view = new DataView(file.buffer);
    const tag = (at: number, name: string) =>
      file.set(new TextEncoder().encode(name), at);
    view.setUint16(4, 1);
    tag(12, 'fvar');
    view.setUint32(20, 28);
    view.setUint32(24, file.length - 28);
    view.setUint16(28 + 4, 16);
    view.setUint16(28 + 8, axes.length);
    view.setUint16(28 + 10, 20);
    axes.forEach((name, index) => {
      tag(44 + 20 * index, name);
    });
    return file.buffer;
  };
  expect(hasWeightAxis(font('Roboto-Regular.ttf').buffer)).toBe(false);
  expect(hasWeightAxis(variable('wdth'))).toBe(false);
  expect(hasWeightAxis(variable('wdth', 'wght'))).toBe(true);
  expect(hasWeightAxis(new ArrayBuffer(2))).toBe(false);
});

test('the font for characters without a font is the one its script writes', () => {
  expect(missingFont()).toStrictEqual(
    new Uint8Array(readFileSync(missingFontPath)),
  );
});
