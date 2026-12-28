// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The card of `runtime-check.ts`'s loose texts: every case of `LOOSE_CASES` as
// two texts of the same characters, style and place in a row of its own. The
// second is the parent of an empty absolute box, which makes the engine send it
// in the strict form (`src/engine/text/loose.rs`), so its `SetText` has the
// place the engine laid each line of both at. It is Lynx XML with a main-thread
// script that calls the Element PAPI, encoded when the check's server is asked
// for it.
//
// The last row has one text without `text-selection`, which no drag selects.
//
// A listener writes the `detail` of the last `selectionchange` of each text to
// the `data-selection` of its row, and one for `tap` makes the page send the
// taps.

import { encodeLynxXML } from '@lynx-js/web-core/encode';

export interface LooseCase {
  name: string;
  /** One `raw-text` each. */
  texts: string[];
  style: string;
  attributes?: Record<string, string>;
}

const WORDS = 'The quick brown fox jumps over the lazy dog and runs away';

/** Characters no registered face covers, which are drawn in the font of the boxes. */
export const UNCOVERED = 'no face covers it';

const CONTENTS: [string, string[], string, Record<string, string>?][] = [
  ['one line', ['Hello, wave'], ''],
  ['wrapped, hanging spaces', [WORDS], ''],
  ['several spaces at a wrap', [WORDS.replaceAll(' ', '   ')], ''],
  ['an empty line', ['above\n\nbelow it'], ''],
  ['an empty first line', ['\nbelow'], ''],
  ['two sources', ['The quick brown', ' fox jumps over the lazy dog'], ''],
  ['marker', [WORDS], 'text-overflow: ellipsis;', { 'text-maxline': '2' }],
  ['wider than its box', ['Incomprehensibilities'], 'width: 90px;'],
  [UNCOVERED, ['가나다라마바사아자차카타파하'], ''],
  ['shrunk to fit', ['Hello, wave'], 'width: auto; align-self: center;'],
];

const FONTS: [string, string][] = [
  ['Roboto 16', 'font-family: Roboto; font-size: 16px;'],
  [
    'Roboto 13.5 line 21.3',
    'font-family: Roboto; font-size: 13.5px; line-height: 21.3px; padding: 3px 7px; border: 1px solid black;',
  ],
  [
    'Roboto 27 spaced',
    'font-family: Roboto; font-size: 27px; font-weight: 700; letter-spacing: 1.5px; color: red;',
  ],
  ['Ahem 20', 'font-family: Ahem; font-size: 20px;'],
];

export const LOOSE_CASES: LooseCase[] = [
  ...FONTS.flatMap(([font, face]) =>
    CONTENTS.flatMap(([content, texts, own, attributes]) =>
      ['start', 'center', 'end'].map((align) => ({
        name: `${font}, ${align}, ${content}`,
        texts,
        style: `width: 180px; ${face} text-align: ${align}; ${own}`,
        ...(attributes === undefined ? {} : { attributes }),
      }))
    )
  ),
  {
    name: 'sixty lines',
    texts: [
      Array.from({ length: 60 }, (_, at) => `line ${String(at)}`).join('\n'),
    ],
    style: 'font-family: Roboto; font-size: 15px; line-height: 21.3px;',
  },
];

export function looseTextCard(): Uint8Array {
  const encoded = encodeLynxXML(`<lynx engine-version="4.2"><style>
.row { display: flex; flex-direction: column; width: 220px; }
.mark { position: absolute; left: 0; top: 0; width: 0; height: 0; }
</style><script thread="main">
globalThis.processData = (data) => data
globalThis.renderPage = () => {
  const page = __CreatePage('0', 0)
  const scroller = __CreateScrollView(0)
  __SetInlineStyles(scroller, 'width: 100%; height: 100%;')
  __AppendElement(page, scroller)
  const cases = ${JSON.stringify(LOOSE_CASES)}
  cases.forEach(({ texts, style, attributes }, at) => {
    for (const form of ['loose', 'strict']) {
      const row = __CreateView(0), text = __CreateText(0)
      __SetClasses(row, 'row')
      __SetID(row, 'row-' + form + '-' + at)
      __SetID(text, form + '-' + at)
      __SetInlineStyles(text, style)
      __SetAttribute(text, 'text-selection', true)
      for (const [name, value] of Object.entries(attributes ?? {})) __SetAttribute(text, name, value)
      __AddEventListener(text, 'selectionchange', (event) => { __SetAttribute(row, 'data-selection', JSON.stringify(event.detail)); __FlushElementTree(row) })
      __AddEventListener(text, 'tap', () => {})
      for (const characters of texts) __AppendElement(text, __CreateRawText(characters))
      if (form === 'strict') {
        const mark = __CreateView(0)
        __SetClasses(mark, 'mark')
        __AppendElement(text, mark)
      }
      __AppendElement(row, text)
      __AppendElement(scroller, row)
    }
  })
  const row = __CreateView(0), text = __CreateText(0)
  __SetClasses(row, 'row')
  __SetID(text, 'unselectable')
  __SetInlineStyles(text, cases[0].style)
  __AppendElement(text, __CreateRawText(cases[0].texts[0]))
  __AppendElement(row, text)
  __AppendElement(scroller, row)
  __FlushElementTree(page)
}
</script><script thread="background">void 0</script></lynx>`);
  if (!encoded.success) throw new Error(`the loose texts: ${encoded.message}`);
  return encoded.buffer;
}
