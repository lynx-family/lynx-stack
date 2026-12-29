// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The widths the engine measured in its Worker against the widths the page
// draws, in a real Chrome.
//
//   pnpm turbo build --filter @lynx-js/web-core-wasm
//   node scripts/text-width-check.ts [--chrome <path>] [--verbose]
//
// The card has each text of `TEXTS` in each font of `FONTS` twice. The first is
// as wide as its characters, and it is sent as one text the browser sets
// (`SetLooseText`), so its box is the engine's width. The second has an empty
// absolute box in it, which makes the engine send its runs (`SetText`), each
// with its advance. Both are compared with the rectangle of the characters
// drawn. A browser lays out in steps of 1/64 px, so a run may differ by that.
// `words` may be measured wider: an element kerns a letter with the space beside
// it in every font, and a canvas in some (`ts/engine-worker/fonts.ts`).
//
// The first view is in "Noto Sans SC" and the second in Georgia, by the `font-family`
// of its element. The text that names no family has that font, in a view of the
// card that is in monospace.
//
// Three families are not there at first, and their texts are compared before and
// after: `Late` is the card's own `@font-face`, whose file the server holds back;
// `Added` is registered by the page after the first screen; `Ranged` is a face of
// the card for the capitals alone. In a second view with the same rules no face
// is added to the document.

import { encodeLynxXML } from '@lynx-js/web-core/encode';

import {
  check,
  evaluate,
  lynxViewTag,
  runCheckPage,
  same,
  waitFor,
  webFont,
} from './chrome-check.ts';

const TEXTS: Record<string, string> = {
  latin: 'AVATAR,LTAV.To-Wave,Yo.office',
  words: 'AVATAR To. Wave Yo, LTAV office affluent',
  spaces: 'two  spaces   and\u00a0one',
  cjk: '他说。」然后（一、二）；「三」，完。水火',
  arabic: 'مرحبا بالعالم لا إله',
  mixed: 'price 25 שלום (abc) مرحبا 12 他说',
  emoji: 'ok 😀 👨‍👩‍👧 1️⃣ done',
};

const FONTS: Record<string, string> = {
  Arial: 'font-family: Arial; font-size: 16px;',
  'Arial, bold and italic':
    'font-family: Arial; font-size: 17.3px; font-weight: 700; font-style: italic;',
  'Arial, spaced':
    'font-family: Arial; font-size: 13.5px; letter-spacing: 1.7px;',
  'Georgia, italic':
    'font-family: Georgia; font-size: 21px; font-style: italic;',
  'Georgia, oblique':
    'font-family: Georgia; font-size: 15px; font-style: oblique 20deg;',
  'Helvetica Neue, condensed':
    'font-family: "Helvetica Neue"; font-size: 18px; font-stretch: condensed;',
  'system-ui': 'font-family: system-ui; font-size: 15px;',
  'system-ui, weight 650':
    'font-family: system-ui; font-size: 23px; font-weight: 650;',
  serif: 'font-family: serif; font-size: 16px;',
  monospace: 'font-family: monospace; font-size: 14px;',
  'no family of its own': 'font-size: 16px;',
  'an unknown family': 'font-family: "No Such Font"; font-size: 16px;',
  'web font': 'font-family: "Noto Sans SC"; font-size: 16px;',
  'web font, bold':
    'font-family: "Noto Sans SC"; font-size: 19px; font-weight: 700;',
  'web font, synthesized':
    'font-family: "Press Start 2P"; font-size: 13px; font-weight: 700; font-style: italic;',
  Late: 'font-family: Late, Georgia; font-size: 16px;',
  Added: 'font-family: Added, Georgia; font-size: 16px;',
  Ranged: 'font-family: Ranged, Georgia; font-size: 16px;',
};

const cases = Object.entries(FONTS).flatMap(([font, style]) =>
  Object.entries(TEXTS).map(([name, text]) => ({
    name: `${font}: ${name}`,
    text,
    style,
  }))
);

function card(): Uint8Array {
  const encoded = encodeLynxXML(`<lynx engine-version="4.2"><style>
@font-face { font-family: Late; src: url('/late.ttf') format('truetype'); }
@font-face { font-family: Ranged; src: url('/ranged.ttf'); unicode-range: U+41-5A; }
.row { font-family: monospace; display: flex; flex-direction: column; align-items: flex-start; width: 3000px; }
.mark { position: absolute; left: 0; top: 0; width: 0; height: 0; }
</style><script thread="main">
globalThis.processData = (data) => data
globalThis.renderPage = () => {
  const page = __CreatePage('0', 0)
  const cases = ${JSON.stringify(cases)}
  cases.forEach(({ text, style }, at) => {
    const row = __CreateView(0)
    __SetClasses(row, 'row')
    for (const form of ['loose', 'strict']) {
      const element = __CreateText(0)
      __SetID(element, form + '-' + at)
      __SetInlineStyles(element, style)
      __AppendElement(element, __CreateRawText(text))
      if (form === 'strict') {
        const mark = __CreateView(0)
        __SetClasses(mark, 'mark')
        __AppendElement(element, mark)
      }
      __AppendElement(row, element)
    }
    __AppendElement(page, row)
  })
  __FlushElementTree(page)
}
</script><script thread="background">void 0</script></lynx>`);
  if (!encoded.success) throw new Error(encoded.message);
  return encoded.buffer;
}

const pageScript = String.raw`
import { addEngineFont } from '/dist/runtime/fonts.js'
window.addEngineFont = addEngineFont
window.errors = []
document.addEventListener('error', (event) => { if (event.detail) errors.push(String(event.detail.error)) }, true)
await Promise.all([addEngineFont('Noto Sans SC', '/fonts/NotoSansSC-Regular.woff2', { weight: '100 900' }), addEngineFont('Press Start 2P', '/fonts/PressStart2P-Regular.ttf')])
await import('/dist/client/index.js')
window.openCard = (id, family) => {
  const view = document.createElement('${lynxViewTag}')
  view.id = id
  view.style.cssText = 'position: absolute; left: 0; top: 0; width: 3000px; height: 6000px'
  view.style.fontFamily = family
  view.url = '/card.web.bundle'
  document.body.append(view)
}
window.inkOf = (node) => {
  const range = document.createRange()
  range.selectNodeContents(node)
  return range.getBoundingClientRect().width
}
// Of each case, the pairs of the engine's width and the drawn one: the loose text, then each run.
window.widthsOf = (id) => ${
  JSON.stringify(cases.map(({ name }) => name))
}.map((name, at) => {
  const root = document.getElementById(id).shadowRoot
  const loose = root.getElementById('loose-' + at), runs = [...root.querySelectorAll('#strict-' + at + ' [l-run]')]
  return {
    name,
    loose: loose.matches('[l-loose]') ? [[parseFloat(loose.style.width), inkOf(loose)]] : [],
    runs: runs.map((run) => [parseFloat(run.style.width), inkOf(run)]),
  }
})
window.familiesOf = (id, at) => [...document.getElementById(id).shadowRoot.querySelectorAll('#loose-' + at + ', #strict-' + at + ' [l-run]')].map((run) => getComputedStyle(run).fontFamily)
window.ready = true
`;

interface Widths {
  name: string;
  loose: [number, number][];
  runs: [number, number][];
}

/** Two of the page's layout units. */
const ROUNDED = 2 / 64;
/** How much wider a text of `words` may be measured. */
const SPACES_NOT_KERNED = 4;

let release: () => void;
const released = new Promise<void>((resolve) => {
  release = resolve;
});

function compare(when: string, widths: Widths[]): void {
  same(widths.length, cases.length, `${when}: every text is drawn`);
  const largest = { by: 0, where: '' }, ofWords = { by: 0, where: '' };
  const wrong: string[] = [];
  let compared = 0;
  for (const { name, loose, runs } of widths) {
    // A text with a right-to-left part has runs in both forms.
    if (
      (loose.length === 0 && !/arabic|mixed/.test(name)) || runs.length === 0
    ) {
      wrong.push(`${name}: no text`);
    }
    for (const [form, pairs] of Object.entries({ loose, runs })) {
      for (const [measured, drawn] of pairs) {
        compared += 1;
        const by = Math.abs(measured - drawn);
        const allowed = name.endsWith(': words') && measured > drawn
          ? SPACES_NOT_KERNED
          : ROUNDED;
        const where = `${name} (${form}): measured ${String(measured)}, drawn ${
          String(drawn)
        }`;
        const worst = allowed === ROUNDED ? largest : ofWords;
        if (by > worst.by) Object.assign(worst, { by, where });
        if (!(by <= allowed)) wrong.push(where);
      }
    }
  }
  console.log(
    `${when}: ${String(compared)} widths, the largest difference is ${
      largest.by.toFixed(4)
    } px, ${largest.where}; of kerned spaces ${
      ofWords.by.toFixed(4)
    } px, ${ofWords.where}`,
  );
  check(
    wrong.length === 0,
    `${when}: a width differs from the drawn one (${
      String(wrong.length)
    }):\n  ${wrong.slice(0, 30).join('\n  ')}`,
  );
}

const NO_FAMILY = 'no family of its own: latin';

/** The text that names no family is drawn in the font of the view's element. */
async function checkHostFont(id: string, family: string): Promise<void> {
  const at = cases.findIndex(({ name }) => name === NO_FAMILY);
  same(
    await evaluate(`familiesOf('${id}', ${String(at)})`),
    [family, family],
    `${id}: the text that names no family is drawn in ${family}`,
  );
}

const widthOf = (widths: Widths[], name: string): number =>
  widths.find((width) => width.name === name)?.loose[0]?.[0] ?? 0;

await runCheckPage({
  name: 'text width check',
  needs: ['client/index.js', 'engine-worker/index.js', 'runtime/fonts.js'],
  html: `<!doctype html>
<html><head><meta charset="utf-8"><style>body { margin: 0 }</style></head>
<body><script type="module">${pageScript}</script></body></html>`,
  metrics: { width: 1200, height: 800 },
  serve(url) {
    const pressStart = webFont(
      new URL('/fonts/PressStart2P-Regular.ttf', url),
    )!;
    if (url.pathname === '/late.ttf') return released.then(() => pressStart);
    if (url.pathname === '/ranged.ttf') return pressStart;
    if (url.pathname === '/card.web.bundle') {
      return { text: card(), type: 'application/octet-stream' };
    }
    return webFont(url);
  },
  async run() {
    await evaluate(`openCard('one', '"Noto Sans SC"')`);
    if (
      !(await waitFor(
        `document.getElementById('one').shadowRoot?.getElementById('strict-0') != null`,
        'the first screen',
      ))
    ) return;
    await evaluate(`new Promise((resolve) => setTimeout(resolve, 500))`);
    const before = await evaluate<Widths[]>(`widthsOf('one')`);
    compare('before the late fonts', before);
    await checkHostFont('one', '"Noto Sans SC"');
    same(
      widthOf(before, NO_FAMILY),
      widthOf(before, 'web font: latin'),
      'the text that names no family is measured in the font of the element',
    );
    release();
    await evaluate(
      `addEngineFont('Added', '/fonts/PressStart2P-Regular.ttf?added')`,
    );
    const wide = widthOf(before, 'web font, synthesized: latin') * 16 / 13;
    for (const family of ['Late', 'Added']) {
      const at = cases.findIndex(({ name }) => name === `${family}: latin`);
      await waitFor(
        `widthsOf('one')[${String(at)}].loose[0][0] === ${String(wide)}`,
        `the text in ${family} is laid out in the loaded font`,
      );
    }
    await evaluate(`new Promise((resolve) => setTimeout(resolve, 200))`);
    const after = await evaluate<Widths[]>(`widthsOf('one')`);
    compare('after they have loaded', after);
    for (const family of ['Late', 'Added']) {
      const name = `${family}: latin`;
      check(
        widthOf(before, name) !== widthOf(after, name),
        `${name}: ${String(widthOf(before, name))} px before the load and ${
          String(widthOf(after, name))
        } px after`,
      );
    }
    check(
      widthOf(after, 'Ranged: latin') > widthOf(before, 'Late: latin')
        && widthOf(after, 'Ranged: latin') < wide,
      'a face with a unicode-range is that of the characters in it alone',
    );

    const faces = await evaluate<string[]>(
      `[...document.fonts].map(({ family }) => family).sort()`,
    );
    same(
      faces.map((family) => family.replaceAll('"', '')).sort(),
      ['Added', 'Late', 'Noto Sans SC', 'Press Start 2P', 'Ranged'],
      'the document has the fonts of the page and of the card',
    );
    await evaluate(`openCard('two', 'Georgia')`);
    await waitFor(
      `document.getElementById('two').shadowRoot?.getElementById('strict-0') != null`,
      'the second view',
    );
    const second = await evaluate<Widths[]>(`widthsOf('two')`);
    compare('a second view', second);
    await checkHostFont('two', 'Georgia');
    check(
      widthOf(second, NO_FAMILY) !== widthOf(before, NO_FAMILY),
      'the text that names no family has another width in the second view',
    );
    same(
      await evaluate(`[...document.fonts].length`),
      faces.length,
      'a second view with the same rules adds no face',
    );
    same(await evaluate(`errors`), [], 'no error is reported');
  },
});
