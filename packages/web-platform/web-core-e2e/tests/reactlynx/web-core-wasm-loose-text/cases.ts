// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The texts of `web-core-wasm-loose-text`: each content in each font at each
// alignment, in a box of one width, so that lines wrap, end in spaces, are empty
// or are cut by a marker.

const WORDS = 'The quick brown fox jumps over the lazy dog and runs away';

interface LooseCase {
  name: string;
  /** One `raw-text` each. */
  texts: string[];
  style?: Record<string, string>;
  maxline?: string;
}

const CONTENTS: LooseCase[] = [
  { name: 'one line', texts: ['Hello, wave'] },
  { name: 'wrapped, hanging spaces', texts: [WORDS] },
  {
    name: 'several spaces at a wrap',
    texts: [WORDS.replaceAll(' ', '   ')],
  },
  { name: 'an empty line', texts: ['above\n\nbelow it'] },
  { name: 'an empty first line', texts: ['\nbelow'] },
  {
    name: 'two sources',
    texts: ['The quick brown', ' fox jumps over the lazy dog'],
  },
  {
    name: 'marker',
    texts: [WORDS],
    style: { textOverflow: 'ellipsis' },
    maxline: '2',
  },
  {
    name: 'wider than its box',
    texts: ['Incomprehensibilities'],
    style: { width: '90px' },
  },
  { name: 'in a system font', texts: ['가나다라마바사아자차카타파하'] },
  {
    name: 'shrunk to fit',
    texts: ['Hello, wave'],
    style: { width: 'auto', alignSelf: 'center' },
  },
];

const FONTS: Record<string, Record<string, string>> = {
  'Noto 16': { fontFamily: '"Noto Sans SC"', fontSize: '16px' },
  'Noto 13.5 line 21.3': {
    fontFamily: '"Noto Sans SC"',
    fontSize: '13.5px',
    lineHeight: '21.3px',
    padding: '3px 7px',
    border: '1px solid black',
  },
  'Noto 27 spaced': {
    fontFamily: '"Noto Sans SC"',
    fontSize: '27px',
    fontWeight: '700',
    letterSpacing: '1.5px',
    color: 'red',
  },
  'Press Start 20': { fontFamily: '"Press Start 2P"', fontSize: '20px' },
};

export const cases: LooseCase[] = [
  ...Object.entries(FONTS).flatMap(([font, face]) =>
    CONTENTS.flatMap(({ name, texts, style, maxline }) =>
      ['start', 'center', 'end'].map((textAlign) => ({
        name: `${font}, ${textAlign}, ${name}`,
        texts,
        style: { width: '180px', ...face, textAlign, ...style },
        ...(maxline === undefined ? {} : { maxline }),
      }))
    )
  ),
  {
    name: 'sixty lines',
    texts: [
      Array.from({ length: 60 }, (_, at) => `line ${String(at)}`).join('\n'),
    ],
    style: {
      fontFamily: '"Noto Sans SC"',
      fontSize: '15px',
      lineHeight: '21.3px',
    },
  },
];
