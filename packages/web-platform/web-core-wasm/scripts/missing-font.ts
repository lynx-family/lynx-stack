// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Writes `src/engine/missing-font.ttf`, the font text without a font is set in:
// `node scripts/missing-font.ts`, after a change here. The file is checked in
// because the engine includes it (`src/engine/text.rs`), also in its native
// tests, and `tests/runtime/font-file.test.ts` compares it with what this script makes.
//
// Every character that shows something has one glyph, the outline of a box, 1
// em wide, the width a CJK font gives a character. A space is as wide and shows
// nothing: that is the ideographic space, which few fonts for other scripts
// have, and any space of a page that registered no font. The line is 0.8 em
// above and 0.2 em below the baseline with no gap. Controls and default
// ignorable characters are left out: they need no glyph, and a font that maps a
// zero-width joiner would show it.
//
// The character map is one `cmap` subtable of format 13, many characters to one
// glyph, which keeps the font under 2 KB. The browser and the engine read it.
// A second one, of format 14, says that the emoji have their glyph with a
// presentation selector after them too. Chrome otherwise draws an emoji with
// U+FE0F in the system's emoji font, whatever font the style names.
//
// The `GSUB` table has one feature that does nothing, `isol`. Without one of
// the Arabic joining features both shapers make substitutions of their own from
// the presentation forms and ligatures the map has. All are the one glyph
// here, so they would join every Arabic word into a single box.

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const missingFontPath: string = fileURLToPath(
  new URL('../src/engine/missing-font.ttf', import.meta.url),
);

const EM = 1000;
const ASCENT = 800;
const DESCENT = 200;
const BOX = 1;
const BLANK = 2;
const GLYPHS = 3;
const LAST_CODE_POINT = 0x10ffff;
const PRESENTATION_SELECTORS = [0xfe0e, 0xfe0f];

const words = (...values: number[]): number[] =>
  values.flatMap((value) => [(value >> 8) & 255, value & 255]);
const longs = (...values: number[]): number[] =>
  values.flatMap((value) => [...words(value >>> 16), ...words(value)]);
const ascii = (text: string): number[] =>
  Array.from(text, (character) => character.charCodeAt(0));

const padded = (length: number): number => Math.ceil(length / 4) * 4;

function glyphOf(code: number): number {
  const character = String.fromCodePoint(code);
  if (
    /[\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(
      character,
    )
  ) return 0;
  return /\p{White_Space}/u.test(character) ? BLANK : BOX;
}

function groups(): number[][] {
  const found: number[][] = [];
  for (let code = 0; code <= LAST_CODE_POINT; code += 1) {
    const glyph = glyphOf(code);
    const last = found.at(-1);
    if (glyph !== 0 && last?.[1] === code - 1 && last[2] === glyph) {
      last[1] = code;
    } else if (glyph !== 0) found.push([code, code, glyph]);
  }
  return found;
}

function emojiSequences(): number[] {
  const ranges: [number, number][] = [];
  for (let code = 0; code <= LAST_CODE_POINT; code += 1) {
    if (!/\p{Emoji}/u.test(String.fromCodePoint(code))) continue;
    const last = ranges.at(-1);
    if (last !== undefined && last[0] + last[1] === code - 1 && last[1] < 255) {
      last[1] += 1;
    } else ranges.push([code, 0]);
  }
  const table = [
    ...longs(ranges.length),
    ...ranges.flatMap(([start, more]) => longs(start * 256 + more)),
  ];
  const header = 10 + 11 * PRESENTATION_SELECTORS.length;
  const records = PRESENTATION_SELECTORS.flatMap((
    selector,
  ) => [...longs(selector).slice(1), ...longs(header, 0)]);
  return [
    ...words(14),
    ...longs(header + table.length, PRESENTATION_SELECTORS.length),
    ...records,
    ...table,
  ];
}

function cmap(): number[] {
  const ranges = groups();
  const sequences = emojiSequences();
  return [
    ...words(0, 2, 0, 5),
    ...longs(20),
    ...words(3, 10),
    ...longs(20 + sequences.length),
    ...sequences,
    ...words(13, 0),
    ...longs(16 + 12 * ranges.length, 0, ranges.length),
    ...longs(...ranges.flat()),
  ];
}

const box = { left: 100, bottom: -100, right: 900, top: 700, stroke: 50 };

function boxGlyph(): number[] {
  const { left, bottom, right, top, stroke } = box;
  const outer = [[left, bottom], [left, top], [right, top], [right, bottom]];
  const inner = [
    [left + stroke, bottom + stroke],
    [right - stroke, bottom + stroke],
    [right - stroke, top - stroke],
    [left + stroke, top - stroke],
  ];
  const points = [...outer, ...inner];
  const deltas = (axis: number): number[] =>
    points.flatMap((point, index) =>
      words(point[axis]! - (points[index - 1]?.[axis] ?? 0))
    );
  return [
    ...words(2, left, bottom, right, top),
    ...words(3, 7),
    ...words(0),
    ...points.map(() => 1),
    ...deltas(0),
    ...deltas(1),
  ];
}

function gsub(): number[] {
  const scripts = [
    ...words(1),
    ...ascii('DFLT'),
    ...words(8, 4, 0, 0, 0xffff, 1, 0),
  ];
  const features = [...words(1), ...ascii('isol'), ...words(8, 0, 0)];
  return [
    ...words(
      1,
      0,
      10,
      10 + scripts.length,
      10 + scripts.length + features.length,
    ),
    ...scripts,
    ...features,
    ...words(0),
  ];
}

function names(): number[] {
  const entries = [[1, 'Lynx Missing Font'], [2, 'Regular'], [
    4,
    'Lynx Missing Font',
  ], [6, 'LynxMissingFont']] as const;
  const strings: number[] = [];
  const records = entries.flatMap(([id, text]) => {
    const encoded = Array.from(
      text,
      (character) => words(character.charCodeAt(0)),
    ).flat();
    const record = words(3, 1, 0x409, id, encoded.length, strings.length);
    strings.push(...encoded);
    return record;
  });
  return [
    ...words(0, entries.length, 6 + records.length),
    ...records,
    ...strings,
  ];
}

function tables(): [string, number[]][] {
  const glyph = boxGlyph();
  const { left, bottom, right, top } = box;
  return [
    ['GSUB', gsub()],
    ['OS/2', [
      ...words(4, EM, 400, 5, 0, 650, 600, 0, 75, 650, 600, 0, 350, 50, 300, 0),
      ...Array<number>(10).fill(0),
      ...longs(0, 0, 0, 0),
      ...ascii('LYNX'),
      ...words(0x40, 0x21, 0xffff),
      ...words(ASCENT, -DESCENT, 0, ASCENT, DESCENT),
      ...longs(0, 0),
      ...words(500, 700, 0, 0x20, 1),
    ]],
    ['cmap', cmap()],
    ['glyf', glyph],
    ['head', [
      ...longs(0x10000, 0x10000, 0, 0x5f0f3cf5),
      ...words(0b11, EM),
      ...longs(0, 0, 0, 0),
      ...words(left, bottom, right, top, 0, 8, 2, 0, 0),
    ]],
    ['hhea', [
      ...longs(0x10000),
      ...words(
        ASCENT,
        -DESCENT,
        0,
        EM,
        left,
        EM - right,
        right,
        1,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        GLYPHS,
      ),
    ]],
    ['hmtx', words(EM, 0, EM, left, EM, 0)],
    ['loca', words(0, 0, glyph.length / 2, glyph.length / 2)],
    ['maxp', [
      ...longs(0x10000),
      ...words(GLYPHS, 8, 2, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0),
    ]],
    ['name', names()],
    ['post', longs(0x30000, 0, 0, 0, 0, 0, 0, 0)],
  ];
}

function checksum(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let sum = 0;
  for (let at = 0; at < bytes.byteLength; at += 4) {
    sum = (sum + view.getUint32(at)) >>> 0;
  }
  return sum;
}

/** The bytes of the font. */
export function missingFont(): Uint8Array {
  const all = tables();
  const header = 12 + 16 * all.length;
  const font = new Uint8Array(
    all.reduce((size, [, data]) => size + padded(data.length), header),
  );
  const selector = Math.floor(Math.log2(all.length));
  const search = 16 << selector;
  font.set([
    ...longs(0x10000),
    ...words(all.length, search, selector, 16 * all.length - search),
  ]);
  let offset = header;
  let head = 0;
  all.forEach(([tag, data], index) => {
    font.set(data, offset);
    const sum = checksum(font.subarray(offset, offset + padded(data.length)));
    font.set(
      [...ascii(tag), ...longs(sum, offset, data.length)],
      12 + 16 * index,
    );
    if (tag === 'head') head = offset;
    offset += padded(data.length);
  });
  font.set(longs((0xb1b0afba - checksum(font)) >>> 0), head + 8);
  return font;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(missingFontPath, missingFont());
}
