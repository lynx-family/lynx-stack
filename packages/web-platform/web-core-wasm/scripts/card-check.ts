// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Compiled ReactLynx cards in a real Chrome: `LynxViewElement` fetches the
// card's `.web.bundle`, the engine's Worker boots its main-thread script, and what
// the card changes reaches the page.
//
//   pnpm turbo build --filter @lynx-js/web-core-wasm
//   node scripts/card-check.ts [--chrome <path>] [--card <name>] [--verbose]
//
// The cards are web-core's own end-to-end cases (`web-core-e2e`), and the `OWN`
// ones those of `web-core-wasm-fixtures`, which compiles both; each expectation
// is read from the card's source. Every card is opened in a fresh view, its
// steps run, and the view is removed. What each card shows is said at its entry
// in `CARDS`.
//
// Then the warm-up of the engine's Worker (`ts/engine-worker/warm-up.ts`): that
// it runs the sample before there is a view and frees it, that a card which
// comes before, during or after it has the same first flush, that a card is drawn
// where the page's first engine Worker fails, and that a page without `Worker`
// starts nothing.
//
// And three lists of 10,000 rows (`long-list-card.ts`): only a built row has an
// element, a jump of ten scrollports shows built rows where the engine has
// them, and with `item-snap`, where every row has an element, a short scroll, a
// jump and a fling end on the start of a row, however far away.
//
// `--card <name>` runs one card, `--card warm-up` and `--card long-list` those; a
// card without an entry is opened with no step of its own, which checks its load
// and that it reports no `error` event.
//
// The server sends no `Cross-Origin-Opener-Policy` or
// `Cross-Origin-Embedder-Policy` header. The check attaches to the engine's Worker
// (`engine-tap.ts`) over the DevTools protocol, and asserts that it is not
// cross-origin isolated and has no `SharedArrayBuffer`, and that the engine is
// freed when the view is removed. A card
// that reports an `error` event fails, with the event's message.

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { DevToolsEvent } from './chrome.ts';
import {
  argument,
  check,
  evaluate,
  lynxViewTag,
  runCheckPage,
  same,
  session,
  swipe,
  waitFor,
  webFont,
} from './chrome-check.ts';
import {
  ENGINE_TAP,
  engineRecord,
  engineWorkers,
  inEngine,
  inWorker as inEngineWorker,
  tapEngineWorkers,
} from './engine-tap.ts';
import { longListCard, ROWS } from './long-list-card.ts';

const crate = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cards = path.resolve(
  crate,
  '../web-core-wasm-fixtures/dist/web-core-e2e',
);
const fontRequests: string[] = [];
const LONG_LIST = 'long-list';
const SNAP_LIST = 'long-list-snap';
const SHORT_ROWS_LIST = 'long-list-short-rows';
const SHORT_ROW = 60;
const INVOKE = 'basic-ref-main-invoke-ui-method';
const ANIMATE = 'api-animate';
const ANIMATION_EVENT = 'api-animation-event';
const DATA = 'api-frame-inner';
const PAINT = 'web-core-wasm-paint';
const LIST = 'web-core-wasm-list';
const SCROLL = 'web-core-wasm-scroll';
const SKIPPED = 'web-core-wasm-skipped';
const WEIGHT = 'web-core-wasm-weight';
const ANIMATION = 'web-core-wasm-animation';
/** The cards of `packages/web-platform/web-core-wasm-fixtures`. */
const OWN = new Set([
  'web-core-wasm-nested-text',
  PAINT,
  LIST,
  SCROLL,
  SKIPPED,
  WEIGHT,
  ANIMATION,
]);
/** The file a card's `@font-face` rule names, at the path the check's server has it. */
const CARD_FONT = '/card-font.ttf';

const PINK = 'rgb(255, 192, 203)';
const GREEN = 'rgb(0, 128, 0)';

/** How long a `log` step waits past the expected count, for one line too many. */
const LOG_SETTLE_MS = 300;
const STILL_MS = 300;

/** What `.paint` of the card sets, and the initial value each returns to. */
const PAINTED: [name: string, set: string, initial: string][] = [
  ['background-attachment', 'fixed', 'scroll'],
  [
    'border-image-source',
    'linear-gradient(rgb(255, 0, 0), rgb(0, 0, 255))',
    'none',
  ],
  ['border-image-slice', '30% fill', '100%'],
  ['border-image-width', '1 2px 3% auto', '1'],
  ['border-image-outset', '1 2px', '0'],
  ['border-image-repeat', 'round space', 'stretch'],
  [
    'mask-image',
    'url("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="), linear-gradient(rgb(0, 0, 0), rgb(0, 0, 0))',
    'none',
  ],
  ['-webkit-mask-position-x', 'calc(100% - 5px), 10px', '0%'],
  ['-webkit-mask-position-y', 'calc(100% - 3px), 20%', '0%'],
  ['mask-size', 'cover, 100px auto', 'auto'],
  ['mask-repeat', 'no-repeat, repeat-x', 'repeat'],
  ['mask-clip', 'content-box, padding-box', 'border-box'],
  ['mask-origin', 'padding-box, content-box', 'border-box'],
  ['mask-composite', 'exclude, intersect', 'add'],
  ['mask-mode', 'alpha, luminance', 'match-source'],
  ['object-position', 'calc(100% - 5px) 3px', '50% 50%'],
  ['image-rendering', 'pixelated', 'auto'],
  ['paint-order', 'stroke markers', 'normal'],
  ['transform-box', 'fill-box', 'view-box'],
];
const SCROLLING = [
  'scroll-snap-type',
  'scroll-padding-top',
  'overscroll-behavior-x',
  'overscroll-behavior-y',
];
// Some versions of Chrome leave the second `auto` of a `mask-size` out.
const painted = (selector: string, names: string[]): string =>
  `(() => { const s = getComputedStyle(target(${
    JSON.stringify(selector)
  })); return ${
    JSON.stringify(names)
  }.map((name) => s.getPropertyValue(name).replace(name === 'mask-size' ? /(?<=^|, )[\\d.]+px(?=,|$)/g : /$^/, '$& auto')) })()`;

/** The first scroll container of a card. A scroller's first child holds the engine's extent; no tag name reaches the page. */
const SCROLLER = ':has(> [l-extent])';

/** Left, top, width and height of the rows at `positions` of the card's list, against the list's box; `undefined` for one that is not there. */
const cellBoxes = (selector: string, positions: number[]): string =>
  `(async () => { const rows = await rowsOf(${
    JSON.stringify(selector)
  }); return ${JSON.stringify(positions)}.map((at) => rows[at]?.box) })()`;
/** Whether `holds`, over the list, its scroller and its rows, comes to hold. */
const listComesTo = (selector: string, holds: string): string =>
  `waitUntil(async () => { const list = target(${
    JSON.stringify(selector)
  }), rows = await rowsOf(${
    JSON.stringify(selector)
  }); return list !== null && (${holds}) })`;

type Step =
  | { kind: 'color'; color: string }
  | { kind: 'text'; text: string }
  | { kind: 'runs'; property: string; values: string[] }
  | { kind: 'face'; family: string; texts: string[]; widths: number[] }
  | { kind: 'scroll'; selector: string; top: number }
  | { kind: 'log'; text: string; count: number }
  /** Scrolls `selector`, or the scroller in it, by `pages` of its width. */
  | { kind: 'scrollPages'; selector: string; pages: number }
  /** Left, top, width and height of each child of `selector`, against its box and in units of its size. */
  | {
    kind: 'children';
    selector: string;
    boxes: [number, number, number, number][];
  }
  /** Waits until `selector` has not moved for `STILL_MS`: the browser snaps to no new place when a snap point goes during a smooth scroll. */
  | { kind: 'still'; selector: string }
  /** Calls a UI method of a node of the card, named in its own tree, in the main-thread realm. */
  | { kind: 'callElement'; selector: string; method: string; params: unknown }
  | { kind: 'scrollTop'; selector: string; top: number }
  /** `selector`, or the scroller in it, comes to this offset. */
  | { kind: 'offset'; selector: string; left: number; top: number }
  | { kind: 'call'; expression: string; result: unknown }
  /** A mouse press at a point of `selector`, from its top left corner. */
  | { kind: 'press'; selector: string; x: number; y: number }
  /** An edit of the focused control, as an input method makes one. */
  | { kind: 'insert'; text: string };

const CARDS: Record<string, Step[]> = {
  // Each paint-only longhand the card's sheet sets is what Chrome computes for
  // the element.
  [PAINT]: [
    {
      kind: 'call',
      expression: painted('#target', PAINTED.map(([name]) => name)),
      result: PAINTED.map(([, set]) => set),
    },
    {
      kind: 'call',
      expression: painted('#child', [
        'image-rendering',
        'paint-order',
        'mask-image',
      ]),
      result: ['pixelated', 'stroke markers', 'none'],
    },
  ],
  // The scroller snaps in the engine, and Chrome gets no snap value: `#snap` rests
  // where an item meets the scroll padding (the third less its scroll
  // margin), and the pager's own rules snap it while the card declares nothing.
  // `contain-bounce` is the engine's own value and reaches Chrome as
  // `contain`.
  [SCROLL]: [
    {
      kind: 'call',
      expression: painted('#snap', SCROLLING),
      result: ['none', '10px', 'contain', 'none'],
    },
    {
      kind: 'call',
      expression: painted('#snap > .shifted', [
        'scroll-snap-align',
        'scroll-snap-stop',
        'scroll-margin-top',
      ]),
      result: ['none', 'normal', '5px'],
    },
    { kind: 'scroll', selector: '#snap', top: 130 },
    { kind: 'scrollTop', selector: '#snap', top: 90 },
    { kind: 'offset', selector: '#snap', left: 0, top: 90 },
    { kind: 'scroll', selector: '#snap', top: 170 },
    { kind: 'scrollTop', selector: '#snap', top: 185 },
    { kind: 'offset', selector: '#snap', left: 0, top: 185 },
    {
      kind: 'call',
      expression: painted('#pager', SCROLLING),
      result: ['none', 'auto', 'auto', 'auto'],
    },
    { kind: 'scrollPages', selector: '#pager', pages: 0.7 },
    { kind: 'offset', selector: '#pager', left: 200, top: 0 },
  ],
  // A pink 100 px box.
  'basic-bindtap': [{ kind: 'color', color: PINK }],
  // What the page sends while the bundle is still being fetched reaches the
  // card once it runs.
  'api-updateData': [{ kind: 'color', color: GREEN }],
  // The text `hello lynx` drawn, its gradient `color` a background clipped to
  // the run's transparent text.
  'basic-element-text-color': [
    { kind: 'text', text: 'hello lynx' },
    { kind: 'runs', property: 'color', values: ['rgba(0, 0, 0, 0)'] },
    { kind: 'runs', property: 'backgroundClip', values: ['text'] },
    {
      kind: 'runs',
      property: 'backgroundImage',
      values: ['linear-gradient(rgb(0, 128, 0), rgb(255, 255, 0))'],
    },
  ],
  // Two texts in a face of the card's `@font-face`, each character 1 em wide.
  // The first screen may be in the next family; the texts are laid out again
  // once the file is there.
  'basic-element-text-extra-font-family': [
    {
      kind: 'face',
      family: '"Press Start 2P E2E"',
      texts: ['EXTRA FONT 0123', 'SHADOW ROOT HOST'],
      widths: [15 * 18, 16 * 14],
    },
  ],
  // A box of `50vw` by `50vh` is half of a 400 px view with `transformVW` and
  // `transformVH`, whose height is `auto`.
  'basic-vw-vh-unit': [
    { kind: 'color', color: 'rgb(0, 0, 255)' },
    {
      kind: 'call',
      expression: `[target().offsetWidth, target().offsetHeight]`,
      result: [200, 200],
    },
  ],
  // `api-frame-data-update` and `api-frame-auto-height`: a `<frame>` is a
  // nested view that gets the card's data, and its page's height is the
  // frame's when that is automatic.
  'api-frame-data-update': [
    {
      kind: 'call',
      expression:
        `inFrame((frame) => frame.querySelector('#frame-data').textContent === 'data:before')`,
      result: true,
    },
  ],
  'api-frame-auto-height': [
    {
      kind: 'call',
      expression:
        `inFrame((frame) => heightOf(target()) > 0 && heightOf(target()) === heightOf(frame.querySelector('[part="page"]')))`,
      result: true,
    },
  ],
  // Animations of `opacity` and `transform` run in the browser from one
  // description, on the engine's clock; `width` comes from the engine.
  [ANIMATION]: [],
  [WEIGHT]: [
    {
      kind: 'runs',
      property: 'fontWeight',
      values: ['500', '600', '700', '900'],
    },
  ],
  // Bold text, which the browser makes bold with no stroke.
  'web-core-wasm-nested-text': [
    { kind: 'runs', property: 'fontWeight', values: ['700', '700'] },
    { kind: 'runs', property: 'webkitTextStrokeWidth', values: ['0px', '0px'] },
  ],
  // `resolveResource` names the image fetched.
  'basic-element-image-src': [
    {
      kind: 'call',
      expression:
        `waitUntil(() => target()?.src).then(() => new URL(target().src).pathname)`,
      result: '/resolved/lynx-logo.jpeg',
    },
  ],
  // An `auto-size` picture of 128 px by 128 px, stretched to the 400 px of its
  // row and shrunk to the 40 px of its column: a square in both.
  'basic-element-image-auto-size': [
    {
      kind: 'call',
      expression:
        `waitUntil(() => target('img').offsetWidth === 400).then(() => sizesOf('img').slice(0, 2))`,
      result: [[400, 400], [40, 40]],
    },
  ],
  // The control lies over the whole field, and an author's
  // `::placeholder` rule reaches the placeholder.
  'basic-element-x-input-placeholder-pseudo-element': [
    {
      kind: 'call',
      expression:
        `((field, control) => [field.offsetWidth, field.offsetHeight, control.offsetWidth, control.offsetHeight])(target('.target'), controlOf('.target'))`,
      result: [300, 40, 300, 40],
    },
    {
      kind: 'call',
      expression:
        `((s) => [s.color, s.fontSize, s.fontWeight])(getComputedStyle(controlOf('.target'), '::placeholder'))`,
      result: ['rgb(255, 0, 0)', '20px', '700'],
    },
  ],
  // The control of a textarea lies over the field too, and holds its value.
  'basic-element-x-textarea-getValue': [
    {
      kind: 'call',
      expression:
        `((field, control) => [field.offsetWidth, field.offsetHeight, control.offsetWidth, control.offsetHeight])(target('.input'), controlOf('.input'))`,
      result: [300, 40, 300, 40],
    },
    { kind: 'call', expression: `controlOf('.input').value`, result: 'hello' },
  ],
  // A press on the border of a field focuses its control in the browser's own
  // handling of it, with no message to the engine.
  'basic-element-x-input-bindinput': [
    {
      kind: 'call',
      expression:
        `(window.focusedAt = [], document.addEventListener('mouseup', () => focusedAt.push(document.getElementById('view').shadowRoot.activeElement?.localName), { once: true }), true)`,
      result: true,
    },
    { kind: 'press', selector: 'input', x: 0.5, y: 0.5 },
    { kind: 'insert', text: 'x' },
    {
      kind: 'call',
      expression: `[focusedAt, controlOf('[l-root]').value]`,
      result: [['input'], 'xbindinput'],
    },
  ],
  // The code of the realm logs `navigator` and `postMessage` as `undefined`,
  // while the ones of the engine's realm stay.
  'api-global-disallowed-vars': [
    { kind: 'log', text: 'main thread: undefined, undefined', count: 1 },
  ],
  // Opens at its second child.
  'basic-element-scroll-view-scroll-to-index': [{
    kind: 'scrollTop',
    selector: SCROLLER,
    top: 300,
  }],
  // One row of pages of the engine's size; the second page, reached by
  // scrolling, stays.
  'basic-element-x-viewpager-ng-bindchange': [
    {
      kind: 'children',
      selector: '.viewpager-content',
      boxes: [[0, 0, 1, 1], [1, 0, 1, 1], [2, 0, 1, 1], [3, 0, 1, 1]],
    },
    { kind: 'scrollPages', selector: '.viewpager-content', pages: 1 },
    {
      kind: 'children',
      selector: '.viewpager-content',
      boxes: [[-1, 0, 1, 1], [0, 0, 1, 1], [1, 0, 1, 1], [2, 0, 1, 1]],
    },
    { kind: 'offset', selector: '.viewpager-content', left: 400, top: 0 },
  ],
  // A hundred cells in two columns, estimated at 100 px and 60 px tall when
  // built: twelve rows of 60 px, the others at the estimate, gaps of 10 px.
  // The first screen builds those the engine's region reaches, a scroll the
  // ones around the new offset. The five rows built above the window come out
  // 40 px shorter each, and the offset follows, so what the window shows stays
  // (scroll anchoring). The way back shows the first ones again. The first cell is a sticky one of one row over both
  // columns: a grid item sticks within its grid area, here its row, so it
  // moves with it, as in web-core.
  [LIST]: [
    {
      kind: 'call',
      expression: listComesTo(
        '#list',
        `list.querySelector('#cell-20') !== null && rows.at(-1)?.box[1] === 5020`,
      ),
      result: true,
    },
    {
      kind: 'call',
      expression: cellBoxes('#list', [0, 1, 2, 3, 20, 99]),
      result: [
        [0, 0, 400, 60],
        [0, 70, 190, 60],
        [210, 70, 190, 60],
        [0, 140, 190, 60],
        [210, 700, 190, 60],
        [0, 5020, 190, 100],
      ],
    },
    {
      kind: 'call',
      expression:
        `[...new Set((await rowsOf('#list')).map(({ box }) => box[3]))].sort((a, b) => a - b)`,
      result: [60, 100],
    },
    { kind: 'call', expression: `target('#cell-60')`, result: null },
    { kind: 'scroll', selector: '#list', top: 2000 },
    {
      kind: 'call',
      expression: listComesTo(
        '#list',
        `rows.every(({ box: [, top, , height], element }) => top + height <= 0 || top >= list.offsetHeight || (element?.querySelector('.cell') ?? null) !== null)
          && list.scrollTop === 1800 && rows[45]?.box[1] === 10 && list.querySelector('#cell-1') !== null && !drawn('#cell-1')`,
      ),
      result: true,
    },
    { kind: 'offset', selector: '#list', left: 0, top: 1800 },
    { kind: 'scroll', selector: '#list', top: 0 },
    {
      kind: 'call',
      expression: listComesTo(
        '#list',
        `drawn('#cell-1') && drawn('#cell-2') && list.scrollTop === 0`,
      ),
      result: true,
    },
  ],
  // What the browser keeps in contents the engine skips. A cell far away: its
  // elements are the same ones when it is back, with the typed text and the
  // nested scroller's offset. A card's own
  // `auto`: no elements before the scroll-view first comes near, drawn when it
  // is there, kept and not drawn when it is far again. Jumps in the list, far
  // down and up: each lands where it was sent, on the cells whose places these
  // are, none 0 tall.
  [SKIPPED]: [
    {
      kind: 'call',
      expression:
        `waitUntil(() => target('#label-0')?.textContent === 'old' && target('#inner'))`,
      result: true,
    },
    {
      kind: 'call',
      expression:
        `(controlOf('#typed').value = 'typed', controlOf('#boxed').value = 'boxed', window.keptField = target('#typed'), true)`,
      result: true,
    },
    { kind: 'scroll', selector: '#inner', top: 70 },
    { kind: 'offset', selector: '#inner', left: 0, top: 70 },
    { kind: 'scroll', selector: '#list', top: 3000 },
    {
      kind: 'call',
      expression:
        `waitUntil(() => !drawn('#typed') && [...target('#list').querySelectorAll('.cell')].some((cell) => Number(cell.id.slice(5)) > 30 && drawn('#' + cell.id)))`,
      result: true,
    },
    { kind: 'scroll', selector: '#list', top: 0 },
    {
      kind: 'call',
      expression: `waitUntil(() => drawn('#typed'))`,
      result: true,
    },
    {
      kind: 'call',
      expression:
        `[target('#typed') === keptField, controlOf('#typed').value, target('#inner').scrollTop, target('#label-0').textContent]`,
      result: [true, 'typed', 70, 'old'],
    },
    { kind: 'call', expression: `atCentre('#boxed')`, result: 'boxed' },
    {
      kind: 'call',
      expression:
        `[target('#leaf'), getComputedStyle(target('#auto')).contentVisibility]`,
      result: [null, 'auto'],
    },
    { kind: 'scroll', selector: '#page', top: 10_000 },
    {
      kind: 'call',
      expression:
        `waitUntil(() => drawn('#leaf')).then(() => (window.keptLeaf = target('#leaf'), target('#page').scrollTop))`,
      result: 4940,
    },
    { kind: 'scroll', selector: '#page', top: 0 },
    {
      kind: 'call',
      expression:
        `waitUntil(() => !drawn('#leaf')).then((away) => [away, target('#leaf') === keptLeaf, target('#auto').offsetHeight])`,
      result: [true, true, 40],
    },
    ...[3000, 500, 4000, 1510, 2400, 0].flatMap((top): Step[] => [
      { kind: 'scroll', selector: '#list', top },
      {
        kind: 'call',
        expression: `waitUntil(() => { const at = ${
          String(Math.floor(top / 80))
        }; return drawn('#cell-' + at) && drawn('#cell-' + (at + 1)) })`,
        result: true,
      },
      { kind: 'still', selector: '#list' },
      {
        kind: 'call',
        expression:
          `(async () => { const list = target('#list'), rows = (await rowsOf('#list')).map(({ box: [, top, , height], element }, at) => [at, top, height, element]); return [list.scrollTop, rows.filter(([, top, height, element]) => element && top < list.offsetHeight && top + height > 0).map(([at, top, height]) => [at, top, height]), rows.filter(([, , height]) => height !== 80).length] })()`,
        result: [
          top,
          [0, 1, 2].map((next) => Math.floor(top / 80) + next).map((
            at,
          ) => [at, at * 80 - top, 80]).filter(([, y = 0]) => y < 100),
          0,
        ],
      },
    ]),
  ],
  // The waterfall of cells of 240 px in a 500 px list.
  'basic-element-list-waterfall': [
    {
      kind: 'call',
      expression: listComesTo('.list', `rows.length === 19`),
      result: true,
    },
    {
      kind: 'call',
      expression: cellBoxes('.list', [0, 1, 2, 3]),
      result: [[0, 0, 240, 185], [250, 0, 240, 295], [0, 185, 240, 172], [
        250,
        295,
        240,
        335,
      ]],
    },
  ],
  // `basic-element-x-swiper-current`, `-mode-carousel` and
  // `-mode-flat-coverflow`: the items in a row, opened at `current`.
  'basic-element-x-swiper-current': [
    {
      kind: 'children',
      selector: '.page > *',
      boxes: [[-1, 0, 1, 1], [0, 0, 1, 1], [1, 0, 1, 1], [2, 0, 1, 1]],
    },
    // Two swipers share the view's 400 px, so a page is 200 px wide.
    { kind: 'scrollPages', selector: '.page > *', pages: 2 },
    { kind: 'offset', selector: '.page > *', left: 400, top: 0 },
  ],
  'basic-element-x-swiper-mode-flat-coverflow': [
    {
      kind: 'children',
      selector: '.page > *',
      boxes: [[0.2, 0, 0.6, 1], [0.8, 0, 0.6, 1], [1.4, 0, 0.6, 1], [
        2,
        0,
        0.6,
        1,
      ]],
    },
  ],
  'basic-element-x-swiper-mode-carousel': [
    {
      kind: 'children',
      selector: '.page > *',
      boxes: [[0, 0, 0.8, 1], [0.8, 0, 0.8, 1], [1.6, 0, 0.8, 1], [
        2.4,
        0,
        0.8,
        1,
      ]],
    },
  ],
  // The toolbar, the header and the slot at the engine's boxes; the fold ends
  // at the header's height less the toolbar's, with the toolbar kept at the
  // top, and the engine takes that offset.
  // 320 px by 600 px, a toolbar of 200 px, a header and a slot of 400 px.
  'basic-element-x-foldview-ng-method-setFoldExpanded-overflow': [
    {
      kind: 'children',
      selector: '#foldview',
      boxes: [[0, 0, 0.7, 0.333], [0, 0, 0.8, 0.667], [0, 0.667, 0.9, 0.667]],
    },
    {
      kind: 'callElement',
      selector: '#foldview',
      method: 'setFoldExpanded',
      params: { offset: 99999, smooth: false },
    },
    {
      kind: 'children',
      selector: '#foldview',
      boxes: [[0, 0, 0.7, 0.333], [0, -0.333, 0.8, 0.667], [
        0,
        0.333,
        0.9,
        0.667,
      ]],
    },
    { kind: 'offset', selector: '#foldview', left: 0, top: 200 },
  ],
  // Opens on its content, with the header above it, the footer below and a
  // room of 30% past each. Its method pulls the header in, where the snap
  // position of it, which the engine changes as it comes into view, keeps it.
  // 800 px tall, a header and a footer of 50 px: the content rests at 290.
  'basic-element-x-refresh-view-demo': [
    {
      kind: 'children',
      selector: '.refresh-view',
      boxes: [[0, -0.362, 1, 0.3], [0, -0.062, 1, 0.063], [0, 0, 1, 1], [
        0,
        1,
        1,
        0.063,
      ], [0, 1.063, 1, 0.3]],
    },
    {
      kind: 'callElement',
      selector: '.refresh-view',
      method: 'autoStartRefresh',
      params: {},
    },
    { kind: 'offset', selector: '.refresh-view', left: 0, top: 240 },
    {
      kind: 'children',
      selector: '.refresh-view',
      boxes: [[0, -0.3, 1, 0.3], [0, 0, 1, 0.063], [0, 0.063, 1, 1], [
        0,
        1.063,
        1,
        0.063,
      ], [0, 1.125, 1, 0.3]],
    },
  ],
  // A UI method called in the main-thread realm is answered by the main
  // thread: `boundingClientRect` relative to the view with an ancestor's
  // transform in it, and a code for an unknown method and a node outside the document.
  // The scroll-view's `scrollTo` is answered; the scroll it asks for is not
  // built yet.
  [INVOKE]: [],
  // `Element.animate` runs as a browser animation of the drawn
  // element: started, paused, resumed, finished and cancelled by its name, a
  // refusal thrown in the call, and an animation ended with its element.
  [ANIMATE]: [],
  // A transition that the engine runs fires web-core's events, with its
  // `params`.
  [ANIMATION_EVENT]: [],
  // The characters of the card's init data, also in a frame.
  [DATA]: [],
};

const pageScript = String.raw`
import { addEngineFont } from '/dist/runtime/fonts.js'
${ENGINE_TAP}
window.errorEvents = []
window.loads = 0
document.addEventListener('error', (event) => {
  if (event.detail === undefined) return
  errorEvents.push(String(event.detail.error?.message) + ' (' + String(event.detail.fileName) + ')')
}, true)
document.addEventListener('load', (event) => {
  if (event.target instanceof HTMLElement && event.target.localName === '${lynxViewTag}') loads += 1
}, true)
await addEngineFont('Noto Sans SC', '/fonts/NotoSansSC-Regular.woff2')
await import('/dist/client/index.js')
window.openCard = (name) => {
  const view = document.createElement('${lynxViewTag}')
  view.id = 'view'
  view.url = '/cards/' + name + '.web.bundle'
  // Nothing is served at the URL the card's frame has.
  view.addEventListener('fetch', (event) => {
    const { pathname } = new URL(event.request.url)
    // A nested view's event reaches the listener too.
    if (pathname === '/dist/api-frame-inner.web.bundle') event.respondWith(fetch('/cards/api-frame-inner.web.bundle'))
  })
  if (name === 'basic-vw-vh-unit') Object.assign(view, { transformVW: true, transformVH: true }).setAttribute('height', 'auto')
  if (name === 'basic-element-image-src') view.resolveResource = (src) => '/resolved/' + src.split('/').pop()
  if (name === 'api-frame-inner') {
    view.initData = { label: '水火' }
    view.globalProps = { message: 'latin' }
  }
  if (name === 'api-updateData') {
    whenRendering(view, () => {
      view.updateData({ mockData: 'updatedData' })
      view.updateGlobalProps({ early: true })
      view.updateI18nResources([i18n('de', 'hallo')], i18n('de').options)
    })
    view.addEventListener('fetch', (event) => event.respondWith(new Promise((resolve) => setTimeout(resolve, 100)).then(() => fetch(event.request))))
  }
  view.initI18nResources = [i18n('en', 'hello')]
  document.body.append(view)
  return true
}
// The instance exists once its card is fetched.
const whenRendering = (view, run) => view.addEventListener('fetch', () => setTimeout(run, 0), { once: true })
window.i18n = (locale, text) => ({ options: { locale, channel: '1', fallback_url: '' }, resource: { text } })
window.heightOf = (element) => element?.getBoundingClientRect().height ?? -1
// Whether \`holds\` comes to hold of the shadow root of the card's one frame.
window.inFrame = async (holds) => {
  for (const deadline = performance.now() + 5000; performance.now() < deadline; await new Promise(requestAnimationFrame)) {
    const frame = target('${lynxViewTag}')?.shadowRoot
    if (frame?.querySelector('#frame-data') && holds(frame)) return true
  }
  return false
}
window.waitUntil = async (holds) => {
  for (const deadline = performance.now() + 5000; performance.now() < deadline; await new Promise(requestAnimationFrame)) {
    if (await holds()) return true
  }
  return false
}
window.target = (selector = '#target') => document.getElementById('view')?.shadowRoot?.querySelector(selector) ?? null
window.drawn = (selector) => target(selector)?.checkVisibility({ contentVisibilityAuto: true }) ?? false
// The id of the element hit where \`selector\` was laid out last. A scroller
// itself, or the first one in a component whose scroller is a box of its own.
window.scrollerOf = (selector) => { const e = target(selector); return e.matches(':has(> [l-extent])') ? e : e.querySelector(':has(> [l-extent])') }
window.childrenOf = (element) => [...element?.children ?? []].filter((child) => !child.matches('[l-extent], [l-text], [l-break], [l-hang]')).map((child) => child.hasAttribute('l-sticky') ? child.firstElementChild : child)
// The characters of the texts below a node, without the line feeds a loose text
// has where the engine broke a line.
window.charactersOf = (node) => (node?.textContent ?? '').replaceAll('\n', '')
// What draws each text below a root: a run of a strict text, or a loose text's
// host. width is the engine's; a loose text has none on the page (null), and
// runtime-check.ts compares such texts with their strict twins.
window.runsOf = (root) => [...root?.querySelectorAll('[l-run], [l-loose]') ?? []].filter((run) => run.textContent !== '').map((run) => {
  const range = document.createRange(); range.selectNodeContents(run)
  return { run, text: run.textContent, family: run.style.fontFamily, left: run.offsetLeft, width: run.hasAttribute('l-run') ? parseFloat(run.style.width) : null, ink: range.getBoundingClientRect().width }
})
// The rows of a list in its order. laidOut is the engine's left, top, width
// and height of the row against the list's box, scrolled as the list is;
// element draws the row, and box is that element's place, or laidOut for
// a row without one: an unbuilt row that is not a snap area.
window.rowsOf = async (selector) => {
  if (target(selector) === null) return []
  const { card, run } = engineOf('view')
  const { box, rows } = await run('tap.handle(tap.engineOf(' + card + ')).then((engine) => {' +
    'const id = __GetElementUniqueID(__QuerySelector(__GetPageElement(), ' + JSON.stringify(selector) + ', {}));' +
    'return { box: engine.laidOutRect(id), rows: [...new Float64Array(engine.childElementIds(id).slice().buffer)].map((row) =>' +
    '({ rect: engine.laidOutRect(row), placeholder: typeof engine.getAttribute(row, "l-list-placeholder") === "string" })) } })')
  const list = target(selector)
  if (list === null) return []
  const rectOf = (record) => {
    const fields = []
    while (record !== '') {
      const colon = record.indexOf(':'), end = colon + 1 + Number(record.slice(0, colon))
      fields.push(Number(record.slice(colon + 1, end)))
      record = record.slice(end)
    }
    return fields.slice(1)
  }
  const elements = childrenOf(list)
  const having = elements.length === rows.length ? rows : rows.filter(({ placeholder }) => !placeholder)
  if (having.length !== elements.length) return []
  const elementOf = new Map(having.map((row, at) => [row, elements[at]]))
  const [x, y] = rectOf(box), at = list.getBoundingClientRect()
  return rows.map((row) => {
    const [rowLeft, rowTop, ...size] = rectOf(row.rect), laidOut = [rowLeft - x - list.scrollLeft, rowTop - y - list.scrollTop, ...size]
    const element = elementOf.get(row)
    if (element === undefined) return { laidOut, box: laidOut }
    const { left, top, width, height } = element.getBoundingClientRect()
    return { element, laidOut, box: [left - at.left, top - at.top, width, height] }
  })
}
window.atCentre = (selector) => {
  const element = target(selector)
  const at = centres[selector] ??= (({ left, top, width, height }) => [left + width / 2, top + height / 2])(element.getBoundingClientRect())
  return element.getRootNode().elementFromPoint(...at).closest('[id]')?.id
}
window.centres = {}
window.controlOf = (selector) => target(selector).querySelector('input, textarea')
window.sizesOf = (selector) => [...document.getElementById('view').shadowRoot.querySelectorAll(selector)].map((element) => [element.offsetWidth, element.offsetHeight])
window.ready = true
`;

const page = `<!doctype html>
<html><head><meta charset="utf-8">
<style>body { margin: 0; font-family: 'Noto Sans SC' } ${lynxViewTag} { position: absolute; left: 0; top: 0; width: 400px; height: 400px }</style>
</head>
<body>
<script type="module">${pageScript}</script>
</body></html>`;

/**
 * A page of its own per case, in a frame of the check page, since a page warms up
 * once. `none` has no `Worker`, and in `fail` the first engine Worker does not
 * load. In `first` a card is there before the client entry, and in `during` one
 * comes with the first message of the engine's Worker, which it sends as it has
 * its instance and before it runs the sample.
 */
const warmUpPage = `<!doctype html>
<html><head><meta charset="utf-8">
<style>body { margin: 0; font-family: 'Noto Sans SC' } ${lynxViewTag} { position: absolute; width: 400px; height: 400px }</style>
<script>
  const mode = new URLSearchParams(location.search).get('mode')
  window.errors = []
  if (mode === 'none') delete window.Worker
  else {
${ENGINE_TAP}
  let started = 0
  window.Worker = class extends Worker {
    constructor(url, options) {
      const engine = String(url).includes('/dist/engine-worker/')
      if (engine) started += 1
      super(engine && started === 1 && mode === 'fail' ? '/none.js' : url, options)
      if (engine && mode === 'during') this.addEventListener('message', () => { drawing ??= open('basic-bindtap') }, { once: true })
    }
  }
  }
  addEventListener('error', (event) => errors.push(String(event.message ?? event.detail?.error)), true)
  addEventListener('unhandledrejection', (event) => errors.push(String(event.reason)))
  window.open = async (card) => {
    const view = document.createElement('${lynxViewTag}')
    view.url = '/cards/' + card + '.web.bundle'
    const loaded = new Promise((resolve) => view.addEventListener('load', resolve, { once: true }))
    document.body.append(view)
    await loaded
    view.remove()
    return [...new Uint8Array(engines[0].received.find(({ type }) => type === 'flush').buffer)].join()
  }
  let drawing
  window.draw = async () => {
    while (mode === 'during' && drawing === undefined) await new Promise((resolve) => setTimeout(resolve, 5))
    return drawing ??= open('basic-bindtap')
  }
</script></head><body>
<script type="module">
  import { addEngineFont } from '/dist/runtime/fonts.js'
  await addEngineFont('Noto Sans SC', '/fonts/NotoSansSC-Regular.woff2')
  if (new URLSearchParams(location.search).get('mode') === 'first') draw()
  await import('/dist/client/index.js')
  window.ready = true
</script>
</body></html>`;

/** What the cards' scripts logged, one line per call, for the card being run. */
let logs: string[] = [];

function watchWorkers(event: DevToolsEvent): void {
  if (event.method === 'Target.attachedToTarget') {
    const info = event.params['targetInfo'] as { type: string; url: string };
    const sessionId = event.params['sessionId'] as string;
    if (info.type !== 'worker') return;
    // A view that is removed at once may have ended it already.
    session.send('Runtime.enable', {}, sessionId).catch(() => {});
  } else if (event.method === 'Runtime.consoleAPICalled') {
    const args = event.params['args'] as {
      value?: unknown;
      description?: string;
    }[];
    const line = args.map((arg) => String(arg.value ?? arg.description)).join(
      ' ',
    );
    logs.push(line);
    if (process.argv.includes('--verbose')) {
      console.log(`  console.${String(event.params['type'])}: ${line}`);
    }
  } else if (
    event.method === 'Runtime.exceptionThrown' && event.sessionId !== undefined
  ) {
    const details = event.params['exceptionDetails'] as {
      exception?: { description?: string };
      text?: string;
    };
    console.error(
      `  worker exception: ${
        details.exception?.description ?? details.text ?? ''
      }`,
    );
  }
}

/** Presses `at` of `selector`, from its top left corner. */
async function tap(
  selector: string,
  at: { x: number; y: number },
): Promise<void> {
  const box = await evaluate<{ x: number; y: number } | null>(
    `(() => { const t = target(${
      JSON.stringify(selector)
    }); if (t === null) return null; const r = t.getBoundingClientRect(); const at = ${
      JSON.stringify(at)
    }; return { x: r.left + at.x, y: r.top + at.y } })()`,
  );
  if (box === null) {
    check(false, `the tap target ${selector} is drawn`);
    return;
  }
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
    await session.send('Input.dispatchMouseEvent', {
      type,
      x: box.x,
      y: box.y,
      button: 'left',
      clickCount: 1,
    });
  }
}

async function runStep(card: string, step: Step): Promise<void> {
  switch (step.kind) {
    case 'color':
      await waitFor(
        `(() => { const t = target(); return t !== null && getComputedStyle(t).backgroundColor === ${
          JSON.stringify(step.color)
        } })()`,
        `${card}: #target to be ${step.color} (it is ${await evaluate<
          string
        >(`String(target() && getComputedStyle(target()).backgroundColor)`)})`,
      );
      return;
    case 'press':
      await tap(step.selector, step);
      return;
    case 'insert':
      await session.send('Input.insertText', { text: step.text });
      return;
    case 'scroll':
      await evaluate(
        `void scrollerOf(${JSON.stringify(step.selector)}).scrollTo({ top: ${
          String(step.top)
        }, behavior: 'instant' })`,
      );
      return;
    case 'still': {
      const read = `scrollerOf(${JSON.stringify(step.selector)}).scrollTop`;
      let last = await evaluate<number>(read);
      for (let since = Date.now(); Date.now() - since < STILL_MS;) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        const now = await evaluate<number>(read);
        if (now !== last) since = Date.now();
        last = now;
      }
      return;
    }
    case 'callElement':
      await inEngine(
        `new Promise((resolve) => __InvokeUIMethod(__QuerySelector(__GetPageElement(), ${
          JSON.stringify(step.selector)
        }, {}), ${JSON.stringify(step.method)}, ${
          JSON.stringify(step.params)
        }, resolve)).finally(() => __FlushElementTree())`,
      );
      return;
    case 'scrollPages':
      await evaluate(
        `(() => { const c = scrollerOf(${
          JSON.stringify(step.selector)
        }); c.scrollTo({ left: c.clientWidth * ${
          String(step.pages)
        }, behavior: 'instant' }) })()`,
      );
      return;
    case 'children': {
      const read = `(() => {
        const host = target(${JSON.stringify(step.selector)})
        const h = host.getBoundingClientRect()
        return childrenOf(scrollerOf(${
        JSON.stringify(step.selector)
      })).map((child) => { const r = child.getBoundingClientRect(); return [(r.left - h.left) / h.width, (r.top - h.top) / h.height, r.width / h.width, r.height / h.height].map((n) => Math.round(n * 1000) / 1000 + 0) })
      })()`;
      const want = JSON.stringify(step.boxes);
      await waitFor(
        `JSON.stringify(${read}) === ${JSON.stringify(want)}`,
        `${card}: the children of ${step.selector} to be at ${want} (they are at ${
          JSON.stringify(await evaluate(read))
        })`,
      );
      return;
    }
    case 'scrollTop':
      await waitFor(
        `target(${JSON.stringify(step.selector)})?.scrollTop === ${
          String(step.top)
        }`,
        `${card}: ${step.selector} scrolled to ${String(step.top)}`,
      );
      return;
    case 'offset': {
      const at =
        `(({ scrollLeft, scrollTop }) => JSON.stringify([scrollLeft, scrollTop]))(scrollerOf(${
          JSON.stringify(step.selector)
        }))`;
      const want = JSON.stringify([step.left, step.top]);
      await waitFor(
        `${at} === '${want}'`,
        `${card}: ${step.selector} to be at the offset ${want}`,
        5000,
      );
      return;
    }
    case 'log': {
      const { text } = step;
      const count = (): number => logs.filter((line) => line === text).length;
      const deadline = Date.now() + 5000;
      while (count() < step.count && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await new Promise((resolve) => setTimeout(resolve, LOG_SETTLE_MS));
      check(
        count() === step.count,
        `${card}: ${text} logged ${String(step.count)} times, not ${
          String(count())
        }`,
      );
      return;
    }
    case 'call': {
      const result = await evaluate<unknown>(
        `(async (view) => (${step.expression}))(document.getElementById('view'))`,
      );
      check(
        JSON.stringify(result) === JSON.stringify(step.result),
        `${card}: ${JSON.stringify(result)} is ${JSON.stringify(step.result)}`,
      );
      return;
    }
    case 'text':
      await waitFor(
        `charactersOf(document.getElementById('view')?.shadowRoot).replace(/\\s+/g, ' ').includes(${
          JSON.stringify(step.text)
        })`,
        `${card}: the text ${JSON.stringify(step.text)}`,
      );
      return;
    case 'face': {
      const runs = `runsOf(document.getElementById('view').shadowRoot)`;
      const wanted = step.texts.map((text, index) => ({
        text,
        family: step.family,
        ink: step.widths[index],
      }));
      const found =
        `${runs}.map(({ text, family, ink }) => ({ text, family, ink }))`;
      await waitFor(
        `JSON.stringify(${found}) === ${
          JSON.stringify(JSON.stringify(wanted))
        }`,
        `${card}: the texts in the face of the card`,
      );
      const asked = fontRequests.length;
      check(
        asked >= 1 && asked <= 2,
        `${card}: the file is asked for by the Worker, and by the page unless its cache has it: ${
          String(asked)
        }`,
      );
      return;
    }
    case 'runs': {
      const values = await evaluate<string[]>(
        `runsOf(document.getElementById('view').shadowRoot).map(({ run }) => getComputedStyle(run)[${
          JSON.stringify(step.property)
        }])`,
      );
      check(
        JSON.stringify(values) === JSON.stringify(step.values),
        `${card}: ${step.property} of the runs is ${JSON.stringify(values)}`,
      );
      return;
    }
  }
}

/** What the main-thread realm hears of UI methods on nodes of its card. */
async function checkMethods(): Promise<void> {
  await evaluate(
    `Object.assign(document.getElementById('view').style, { left: '20px', top: '10px' })`,
  );
  const answers = await inEngine<
    Record<string, { code: number; data?: Record<string, unknown> }>
  >(
    `(async () => {
      const page = __GetPageElement()
      const find = (selector) => __QuerySelector(page, selector, {})
      const call = (element, method, params) => new Promise((resolve) => {
        let returned = false
        __InvokeUIMethod(element, method, params, (result) => resolve({ ...result, returned }))
        returned = true
      })
      const target = find('#target')
      const before = await call(target, 'boundingClientRect', {})
      __AddInlineStyle(page, 'transform', 'translateX(30px)')
      const moved = await call(target, 'boundingClientRect', {})
      const scrolled = await call(find('#scroll-view'), 'scrollTo', { offset: 40, smooth: false })
      const indexed = await call(find('#scroll-view'), 'scrollTo', { index: 1, smooth: false })
      const unknown = await call(target, 'noSuchMethod', {})
      __AddInlineStyle(target, 'display', 'none')
      const boxless = await call(target, 'boundingClientRect', {})
      const boxlessMethod = await call(target, 'scrollTo', {})
      const never = __CreateView(0)
      __SetID(never, 'never')
      __AddInlineStyle(never, 'display', 'none')
      __AppendElement(page, never)
      const neverDrawn = await call(never, 'boundingClientRect', {})
      const detached = await call(__CreateView(0), 'boundingClientRect', {})
      __AddInlineStyle(target, 'display', 'linear')
      const back = await call(target, 'boundingClientRect', {})
      return { before, moved, scrolled, indexed, unknown, boxless, boxlessMethod, neverDrawn, detached, back }
    })()`,
  );
  const drawn = await evaluate<
    { left: number; id: string; origin: { left: number; top: number } }
  >(
    `({
      origin: { left: document.getElementById('view').getBoundingClientRect().left, top: document.getElementById('view').getBoundingClientRect().top },
      left: target().getBoundingClientRect().left - document.getElementById('view').getBoundingClientRect().left,
      id: target().id,
    })`,
  );
  const left = (name: string): number => Number(answers[name]?.data?.['left']);
  check(
    answers['before']?.code === 0 && left('moved') === left('before') + 30
      && left('moved') === drawn.left,
    `boundingClientRect is relative to the view and has the ancestor's transform: ${
      JSON.stringify(answers)
    }`,
  );
  check(
    answers['moved']?.data?.['id'] === 'target'
      && !('dataset' in (answers['moved'].data ?? {})),
    'boundingClientRect names the element by its id, as web-core does',
  );
  check(
    (answers['before'] as unknown as { returned: boolean }).returned,
    'the callback runs after the call returned',
  );
  same(
    [answers['scrolled']?.code, answers['indexed']?.code],
    [0, 0],
    'the scroll-view takes its own scrollTo',
  );
  check(
    answers['unknown']?.code === 3,
    `an unknown method is code 3: ${JSON.stringify(answers['unknown'])}`,
  );
  const { left: viewLeft, top: viewTop } = drawn.origin;
  for (
    const [name, id] of [['boxless', 'target'], [
      'neverDrawn',
      'never',
    ]] as const
  ) {
    same(
      { code: answers[name]?.code, data: answers[name]?.data },
      {
        code: 0,
        data: {
          id,
          left: -viewLeft,
          right: -viewLeft,
          top: -viewTop,
          bottom: -viewTop,
          width: 0,
          height: 0,
        },
      },
      `a node with no box (${name}) has web-core's empty rectangle: the browser's zeros, less the view's origin`,
    );
  }
  same([viewLeft, viewTop], [20, 10], 'the view was moved off the origin');
  same(
    answers['boxlessMethod']?.code,
    0,
    'another method of a node with no box does nothing and succeeds, as the engine\'s method table has it',
  );
  check(
    answers['detached']?.code === 2,
    `a node outside the document is code 2: ${
      JSON.stringify(answers['detached'])
    }`,
  );
  await evaluate(
    `Object.assign(document.getElementById('view').style, { left: '', top: '' })`,
  );
  check(
    answers['back']?.code === 0,
    `a node that has a box again is answered: ${
      JSON.stringify(answers['back'])
    }`,
  );
}

/** The browser animations of the target of `api-animate`, started and driven from both realms. */
async function checkAnimations(): Promise<void> {
  interface Seen {
    state: string;
    timing: Record<string, unknown>;
    keyframes: Record<string, unknown>[];
  }
  const seen = (): Promise<Seen[]> =>
    evaluate<Seen[]>(`target().getAnimations().map((animation) => {
      const { duration, delay, iterations, direction, fill, easing } = animation.effect.getTiming()
      const keyframes = animation.effect.getKeyframes().map(({ offset, easing, opacity }) => ({ offset, easing, opacity }))
      return { state: animation.playState, timing: { duration, delay, iterations: String(iterations), direction, fill, easing }, keyframes }
    })`);
  const operate = async (
    operation: number,
    ...rest: string[]
  ): Promise<Seen[]> => {
    await inEngine(
      `__ElementAnimate(__QuerySelector(__GetPageElement(), '#target', {}), [${
        [operation, '\'a\'', ...rest].join()
      }])`,
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    return seen();
  };
  const [started] = await operate(
    0,
    `[{ opacity: 1, easing: 'ease-in' }, { opacity: 0.25, offset: 0.5 }, { opacity: 0 }]`,
    `{ duration: 100000, delay: 10, iterationCount: 3, direction: 'alternate', fillMode: 'both', timingFunction: 'ease-out' }`,
  );
  same(
    started,
    {
      state: 'running',
      timing: {
        duration: 100000,
        delay: 10,
        iterations: '3',
        direction: 'alternate',
        fill: 'both',
        easing: 'ease-out',
      },
      keyframes: [
        { offset: null, easing: 'ease-in', opacity: '1' },
        { offset: 0.5, easing: 'linear', opacity: '0.25' },
        { offset: null, easing: 'linear', opacity: '0' },
      ],
    },
    'the main-thread animation has the keyframes and the timing the card gave',
  );
  same(
    (await operate(2)).map((one) => one.state),
    ['paused'],
    'PAUSE pauses it',
  );
  same(
    (await operate(1)).map((one) => one.state),
    ['running'],
    'PLAY resumes it',
  );
  same((await operate(3)).length, 0, 'CANCEL cancels it');
  await operate(
    0,
    `[{ opacity: 0 }]`,
    `{ duration: 100000, fillMode: 'forwards' }`,
  );
  same(
    (await operate(4)).map((one) => one.state),
    ['finished'],
    'FINISH finishes it, and its fill holds',
  );
  same(
    (await operate(2)).map((one) => one.state),
    ['finished'],
    'and lets go of its name',
  );
  const thrown = await inEngine<string[]>(
    `(() => {
      const target = __QuerySelector(__GetPageElement(), '#target', {})
      const refused = (args) => { try { __ElementAnimate(target, args); return 'none' } catch (error) { return error.name + ': ' + error.message } }
      const bad = refused([0, 'bad', [{ offset: 2, opacity: 0 }], { duration: 1 }])
      const easing = refused([0, 'bad', [{ opacity: 0 }], { duration: 1, timingFunction: 'no-such-easing' }])
      const direction = refused([0, 'bad', [{ opacity: 0 }], { duration: 1, direction: 'sideways' }])
      __ElementAnimate(target, [0, 'endless', [{ opacity: 0 }], { duration: 100000, iterationCount: 'infinite' }])
      return [bad, easing, direction, refused([4, 'endless'])]
    })()`,
  );
  check(
    thrown.slice(0, 3).every((text) => text.startsWith('TypeError: ')),
    `a call the standard refuses throws a TypeError in the call: ${
      JSON.stringify(thrown)
    }`,
  );
  check(
    thrown[3]?.startsWith('InvalidStateError: ') === true,
    `finishing an endless animation throws: ${String(thrown[3])}`,
  );
  same(
    (await seen()).at(-1)?.timing['iterations'],
    'Infinity',
    'the endless animation runs',
  );

  await evaluate(`window.held = target().getAnimations()`);
  await inEngine(
    `(() => { const page = __GetPageElement(); __AddInlineStyle(__QuerySelector(page, '#target', {}), 'display', 'none'); __FlushElementTree() })()`,
  );
  await waitFor(
    `held.some((animation) => animation.playState === 'idle') && held.every((animation) => animation.playState !== 'running')`,
    'the running animations of an element that left the page to be cancelled',
  );
}

/** The object a main-thread listener is handed for a transition, and that nothing is left running after it. */
async function checkAnimationEvent(): Promise<void> {
  const event = await inEngine<Record<string, unknown>>(
    `new Promise((resolve) => {
      const page = __GetPageElement()
      const target = __QuerySelector(page, '#tap1', {})
      __AddEventListener(page, 'transitionend', ({ type, params, detail, target }) => resolve({ type, params, detail, id: target.id }), {})
      __AddInlineStyle(target, 'transition', 'opacity 50ms linear')
      __FlushElementTree()
      __AddInlineStyle(target, 'opacity', '0.5')
      __FlushElementTree()
    })`,
  );
  same(
    event,
    {
      type: 'transitionend',
      params: {
        animation_type: 'keyframe-animation',
        animation_name: 'opacity',
        new_animator: true,
      },
      detail: {},
      id: 'tap1',
    },
    'a transition event bubbles to the page with web-core\'s params',
  );
  same(
    await evaluate<number>(
      `document.getElementById('view').shadowRoot.getAnimations().length`,
    ),
    0,
    'the browser holds no transition that ended',
  );
}

/** What the browser runs of the card's animations, on whose clock, and how much the engine sends and ticks meanwhile. */
async function checkBrowserAnimations(): Promise<void> {
  await inEngine(
    `void (self.style = (id, styles) => {
      const box = __QuerySelector(__GetPageElement(), '#' + id, {})
      for (const [name, value] of Object.entries(styles)) __AddInlineStyle(box, name, value)
      __FlushElementTree()
      return performance.timeOrigin + performance.now()
    })`,
  );
  const style = (id: string, styles: Record<string, string>): Promise<number> =>
    inEngine(`style(${JSON.stringify(id)}, ${JSON.stringify(styles)})`);
  const sleep = (ms: number): Promise<void> =>
    new Promise((resolve) => setTimeout(resolve, ms));
  const during = async (
    ms: number,
  ): Promise<{ ticks: number; flushes: number }> => {
    const engine = await engineRecord();
    const counted = async (): Promise<{ ticks: number; flushes: number }> => ({
      ticks: await inEngineWorker(`${engine}.ticks`),
      flushes: await evaluate(
        `engineOf('view').received.filter(({ type }) => type === 'flush').length`,
      ),
    });
    const before = await counted();
    await sleep(ms);
    const after = await counted();
    return {
      ticks: after.ticks - before.ticks,
      flushes: after.flushes - before.flushes,
    };
  };
  const x = (id: string): Promise<number> =>
    evaluate(`new DOMMatrix(getComputedStyle(target('#${id}')).transform).e`);
  const opacity = (id: string): Promise<number> =>
    evaluate(`Number(getComputedStyle(target('#${id}')).opacity)`);
  const runs = (id: string, count: number): Promise<boolean> =>
    waitFor(
      `target('#${id}').getAnimations().length === ${String(count)}`,
      `${String(count)} animations of ${id} in the browser`,
    );

  const asked = await style('one', {
    animation: 'sweep 100s linear infinite, fade 100s linear infinite',
  });
  await runs('one', 2);
  const [starts, seen] = await evaluate<[number[], number]>(
    `[target('#one').getAnimations().map((one) => one.startTime + performance.timeOrigin), performance.timeOrigin + performance.now()]`,
  );
  check(
    starts.every((start) => start > asked - 20 && start <= seen),
    `the start is on the page's clock: ${
      JSON.stringify([asked, starts, seen])
    }`,
  );
  await sleep(100);
  const quiet = await during(500);
  check(
    quiet.ticks <= 1 && quiet.flushes === 0,
    `an endless animation the browser runs costs the engine nothing: ${
      JSON.stringify(quiet)
    }`,
  );

  await style('two', { animation: 'mixed 100s linear infinite' });
  await runs('two', 1);
  const mixed = await during(500);
  check(
    mixed.ticks > 10 && mixed.flushes > 10,
    `the width beside the transform comes from the engine: ${
      JSON.stringify(mixed)
    }`,
  );
  const both = await evaluate<[number, number]>(
    `[new DOMMatrix(getComputedStyle(target('#two')).transform).e, target('#two').offsetWidth - 40]`,
  );
  check(
    Math.abs(both[0] - both[1]) < 2,
    `and is where the transform is: ${JSON.stringify(both)}`,
  );
  await style('two', { animation: 'none' });
  await runs('two', 0);

  await style('one', { animation: 'none' });
  await runs('one', 0);
  await style('one', { animation: 'sweep 100s linear' });
  await runs('one', 1);
  await sleep(200);
  await style('one', { 'animation-play-state': 'paused' });
  await waitFor(
    `target('#one').getAnimations().every((one) => one.playState === 'paused')`,
    'it to be paused',
  );
  const held = await x('one');
  await sleep(100);
  same(await x('one'), held, 'a paused animation holds its value');
  const resumed = await style('one', { 'animation-play-state': 'running' });
  await waitFor(
    `target('#one').getAnimations().every((one) => one.playState === 'running')`,
    'it to be resumed',
  );
  const [now, moved] = await evaluate<[number, number]>(
    `new Promise((resolve) => requestAnimationFrame((now) => resolve([now + performance.timeOrigin, new DOMMatrix(getComputedStyle(target('#one')).transform).e])))`,
  );
  check(
    Math.abs(moved - held - (now - resumed) / 1000) < 0.05,
    `and goes on from it: ${JSON.stringify([held, moved, now - resumed])}`,
  );

  await style('one', { animation: 'fade 200ms linear 200ms', opacity: '0.5' });
  await sleep(100);
  same(await opacity('one'), 0.5, 'the underlying value shows in the delay');
  await waitFor(
    `getComputedStyle(target('#one')).opacity !== '0.5'`,
    'the animation to begin after its delay',
  );
  await runs('one', 0);
  same(
    [await opacity('one'), await x('one')],
    [0.5, 0],
    'and shows again after an animation without a fill',
  );

  await style('two', {
    transition: 'transform 1s linear',
    transform: 'translateX(0px)',
  });
  await sleep(50);
  await style('two', { transform: 'translateX(100px)' });
  await waitFor(
    `new DOMMatrix(getComputedStyle(target('#two')).transform).e > 40`,
    'the transition to be under way',
  );
  const frames = evaluate<[number, number][]>(
    `new Promise((resolve) => {
      const seen = []
      const frame = (now) => {
        seen.push([now, new DOMMatrix(getComputedStyle(target('#two')).transform).e])
        if (seen.length < 40) requestAnimationFrame(frame)
        else resolve(seen)
      }
      requestAnimationFrame(frame)
    })`,
  );
  await sleep(150);
  await style('two', { transform: 'translateX(0px)' });
  const path = await frames;
  const steps = path.slice(1).map(([at, value], index) =>
    Math.abs(value - path[index]![1]) - (at - path[index]![0]) / 10
  );
  check(
    path.at(-1)![1] < Math.max(...path.map(([, value]) => value)),
    `the transition turned: ${JSON.stringify(path.at(-1))}`,
  );
  check(Math.max(...steps) < 8, `without a jump: ${JSON.stringify(path)}`);
  await runs('two', 0);
  same(await x('two'), 0, 'and ends where the engine has it');
}

async function checkLongLists(): Promise<void> {
  const list = { selector: '#list' };
  const step = (step: Step): Promise<void> => runStep('long-list', step);
  const open = async (card: string): Promise<void> => {
    await evaluate(
      `(document.getElementById('view')?.remove(), openCard('${card}'))`,
    );
    await step({
      kind: 'call',
      expression: listComesTo(
        '#list',
        `rows.length === ${String(ROWS)} && drawn('#cell-3')`,
      ),
      result: true,
    });
    await step({ kind: 'still', ...list });
  };
  // The rows in the window: which one, its top, whether it is drawn where the engine has it, and whether its contents are.
  const shown =
    `(await rowsOf('#list')).flatMap(({ box, laidOut, element }, at) => box[1] < 400 && box[1] + box[3] > 0 ? [[at, box[1], String(box) === String(laidOut), element?.querySelector('#cell-' + at)?.offsetHeight === box[3]]] : [])`;
  const rows = (top: number): [number, number, boolean, boolean][] =>
    [0, 1, 2, 3].map((at) => [top / 100 + at, at * 100, true, true]);
  const elements =
    `[target('#list').childElementCount, (await rowsOf('#list')).filter(({ element }) => element).length + 1, target('#list').scrollHeight]`;

  await open(LONG_LIST);
  for (const top of [0, 4000]) {
    await step({ kind: 'scroll', ...list, top });
    await step({
      kind: 'call',
      expression: `waitUntil(() => drawn('#cell-${String(top / 100 + 3)}'))`,
      result: true,
    });
    await step({
      kind: 'call',
      expression: `[target('#list').scrollTop, ${shown}]`,
      result: [top, rows(top)],
    });
    const [count = 0, built = 0, extent] = await evaluate<number[]>(
      `(async () => ${elements})()`,
    );
    same(
      [count, extent],
      [built, ROWS * 100],
      'long-list: an element per built row and the extent',
    );
    check(
      built > 4 && built < 60,
      `long-list: few rows are built: ${String(built)}`,
    );
  }

  const position = (params: object): Step => ({
    kind: 'callElement',
    ...list,
    method: 'scrollToPosition',
    params,
  });
  const fling = async (): Promise<void> => {
    const built = await evaluate<number>(
      `rowsOf('#list').then((rows) => rows.findLastIndex(({ element }, at) => element?.querySelector('#cell-' + at)))`,
    );
    const late = await swipe(200, 300, 0, -250, 12_000);
    await step({ kind: 'still', ...list });
    const top = await evaluate<number>(`target('#list').scrollTop`);
    console.log(
      `long-list: the fling of a snap list ended at ${
        String(top)
      }; rows were built up to ${
        String(built)
      } before it; its last touch event was sent ${
        late.toFixed(1)
      } ms after it was due`,
    );
  };
  // Every scroll ends on the start of a row, one that was not built when it
  // began too, with its rows drawn.
  const ends: [
    name: string,
    scroll: () => Promise<void>,
    holds: (top: number) => boolean,
  ][] = [
    [
      'a scroll by more than half a row',
      () => step({ kind: 'scroll', ...list, top: 60 }),
      (top) => top === 100,
    ],
    [
      'a scroll of the page',
      () => step({ kind: 'scroll', ...list, top: 4000 }),
      (top) => top === 4000,
    ],
    [
      'a jump',
      () => step(position({ position: 500 })),
      (top) => top === 50_000,
    ],
    [
      'a smooth jump',
      () => step(position({ position: 500, smooth: true })),
      (top) => top === 50_000,
    ],
    ['a fling', fling, (top) => top % 100 === 0 && top >= 300],
  ];
  for (const [name, scroll, holds] of ends) {
    await open(SNAP_LIST);
    same(
      await evaluate(`target('#list').childElementCount < 60`),
      true,
      'long-list: an element per built row of a snap list too',
    );
    await scroll();
    await step({ kind: 'still', ...list });
    const top = await evaluate<number>(`target('#list').scrollTop`);
    check(
      holds(top),
      `long-list: ${name} of a snap list ends at ${String(top)}`,
    );
    await step({ kind: 'call', expression: shown, result: rows(top) });
  }

  // Rows shorter than their estimate, so that every row on the way to the target changes size.
  const first =
    `(await rowsOf('#list')).findIndex(({ box }) => box[1] + box[3] > 0)`;
  for (const smooth of [false, true]) {
    await open(SHORT_ROWS_LIST);
    await step(position({ position: 500, smooth }));
    await step({ kind: 'still', ...list });
    await step({
      kind: 'call',
      expression:
        `[${first}, (await rowsOf('#list'))[500].box[1], (await rowsOf('#list'))[500].box[3], drawn('#cell-500')]`,
      result: [500, 0, SHORT_ROW, true],
    });
  }
  await evaluate(`document.getElementById('view').remove()`);
}

async function checkWarmUp(): Promise<void> {
  const open = async (mode: string): Promise<boolean> => {
    await evaluate(
      `(() => { window.frame = document.createElement('iframe'); frame.style.cssText = 'width: 400px; height: 400px'; frame.src = '/warm-up?mode=${mode}'; document.body.append(frame) })()`,
    );
    return waitFor(
      `frame.contentWindow.ready === true`,
      `warm-up: the page (${mode})`,
    );
  };
  /** The first flush of the page's card. */
  const draw = async (state: string): Promise<string | undefined> => {
    const flush = await evaluate<string | undefined>(
      `Promise.race([frame.contentWindow.draw(), new Promise((resolve) => setTimeout(resolve, 5000))])`,
    );
    same(
      [flush === undefined, await evaluate(`frame.contentWindow.errors`)],
      [false, []],
      `warm-up: a card is drawn ${state}`,
    );
    return flush;
  };
  /** Whether each engine of the frame's Worker is a card's, and how often it was freed. */
  const engines = async (settled: string): Promise<[boolean, number][]> => {
    let found: [boolean, number][] = [];
    const deadline = Date.now() + 5000;
    do {
      await new Promise((resolve) => setTimeout(resolve, 20));
      const [, worker] = engineWorkers;
      if (worker === undefined) continue;
      found = await inEngineWorker(
        `tap.engines.map(({ card, freed }) => [card !== undefined, freed])`,
        worker,
      );
    } while (found.join() !== settled && Date.now() < deadline);
    return found;
  };
  const close = async (): Promise<void> => {
    await evaluate(`frame.remove()`);
    const deadline = Date.now() + 5000;
    while (engineWorkers.length > 1 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  logs = [];
  const flushes: (string | undefined)[] = [];
  if (await open('run')) {
    same(
      await engines('false,1'),
      [[false, 1]],
      'warm-up: a page without a view runs the sample once and frees its engine',
    );
    same(logs, [], 'warm-up: the sample logs nothing');
    flushes.push(await draw('after the sample'));
    await close();
  }
  if (await open('during')) {
    flushes.push(await draw('that comes with the instance'));
    same(
      await engines('false,1,true,1'),
      [[false, 1], [true, 1]],
      'warm-up: a card that comes with the instance starts after the sample',
    );
    await close();
  }
  if (await open('first')) {
    flushes.push(await draw('that was there first'));
    same(
      await engines('true,1'),
      [[true, 1]],
      'warm-up: the sample is left out when a card waits for the instance',
    );
    await close();
  }
  check(
    flushes.length === 3 && new Set(flushes).size === 1,
    `warm-up: the first flush is the same after the sample as without it: ${
      flushes.map((flush) => String(flush?.length)).join()
    }`,
  );
  if (await open('fail')) {
    await draw('where the first engine Worker fails to load');
    await close();
  }
  if (await open('none')) {
    const files =
      `frame.contentWindow.performance.getEntriesByType('resource').filter((entry) => /\\.wasm$|\\/engine-worker\\//.test(entry.name)).length`;
    same(
      await evaluate(
        `[${files}, frame.contentWindow.customElements.get('${lynxViewTag}') !== undefined]`,
      ),
      [0, true],
      'warm-up: a page without Worker evaluates the client entry and starts and downloads nothing',
    );
    await close();
  }
}

async function runCard(card: string, steps: Step[]): Promise<void> {
  const errorsBefore = await evaluate<number>('errorEvents.length');
  const loadsBefore = await evaluate<number>('loads');
  const started = Date.now();
  logs = [];
  await evaluate(`openCard(${JSON.stringify(card)})`);
  if (
    !(await waitFor(
      `loads > ${String(loadsBefore)}`,
      `${card}: the load event`,
    ))
  ) return;
  console.log(`${card}: load after ${String(Date.now() - started)} ms`);
  const isolation = `[self.crossOriginIsolated, typeof SharedArrayBuffer]`;
  same(
    await inEngineWorker(isolation),
    [false, 'undefined'],
    `${card}: the engine's Worker is not cross-origin isolated and has no SharedArrayBuffer`,
  );
  const engine = await engineRecord();
  for (const step of steps) await runStep(card, step);
  if (card === 'api-global-disallowed-vars') {
    const globals = await inEngine<string>(
      '[typeof navigator, typeof postMessage].join()',
    );
    check(
      globals === 'object,function',
      `the engine's Worker keeps its own navigator and postMessage: ${globals}`,
    );
  }
  if (card === 'api-updateData') {
    same(
      await inEngine(
        `_I18nResourceTranslation({ locale: 'de', channel: '1', fallback_url: '' })`,
      ),
      { text: 'hallo' },
      'a resource given before the card started is found',
    );
    same(
      await inEngine(`lynx.__globalProps.early`),
      true,
      'global props given before the card started are the card\'s',
    );
  }
  if (card === ANIMATION_EVENT) await checkAnimationEvent();
  if (card === ANIMATION) await checkBrowserAnimations();
  if (card === ANIMATE) await checkAnimations();
  if (card === INVOKE) await checkMethods();
  const errors = await evaluate<string[]>(
    `errorEvents.slice(${String(errorsBefore)})`,
  );
  check(errors.length === 0, `${card}: no error event: ${errors.join('; ')}`);
  await evaluate(`document.getElementById('view').remove()`);
  const ended = Date.now() + 5000;
  const freed = (): Promise<number> => inEngineWorker(`${engine}.freed`);
  while ((await freed()) === 0 && Date.now() < ended) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  same(
    await freed(),
    1,
    `${card}: the engine is freed when the view is removed`,
  );
}

function cardFile(name: string): string {
  if (OWN.has(name)) {
    return path.resolve(
      crate,
      `../web-core-wasm-fixtures/dist/${name}/${name}.web-${name}.bundle`,
    );
  }
  return path.join(cards, `${name}.web.bundle`);
}

const only = argument('--card');
const selected: [string, Step[]][] = only === undefined
  ? Object.entries(CARDS)
  : only === 'warm-up' || only === LONG_LIST
  ? []
  : [[only, CARDS[only] ?? []]];
for (const [name] of selected) {
  if (!existsSync(cardFile(name))) {
    throw new Error(
      `${name}.web.bundle is missing: run \`pnpm turbo build --filter @lynx-js/web-core-wasm-fixtures\` first`,
    );
  }
}

await runCheckPage({
  name: `card check over ${String(selected.length)} cards`,
  needs: [
    'client/index.js',
    'engine-worker/index.js',
    'engine/web_core_wasm.js',
    'engine/web_core_wasm_bg.wasm',
  ],
  html: page,
  metrics: { width: 800, height: 800 },
  serve(url) {
    const font = webFont(url);
    if (font !== undefined) return font;
    if (url.pathname === '/warm-up') {
      return { text: warmUpPage, type: 'text/html; charset=utf-8' };
    }
    if (url.pathname === CARD_FONT) {
      fontRequests.push(url.pathname);
      return webFont(new URL('/fonts/PressStart2P-Regular.ttf', url));
    }
    if (url.pathname === `/cards/${LONG_LIST}.web.bundle`) {
      return { text: longListCard(false), type: 'application/octet-stream' };
    }
    if (url.pathname === `/cards/${SHORT_ROWS_LIST}.web.bundle`) {
      return {
        text: longListCard(false, SHORT_ROW),
        type: 'application/octet-stream',
      };
    }
    if (url.pathname === `/cards/${SNAP_LIST}.web.bundle`) {
      return { text: longListCard(true), type: 'application/octet-stream' };
    }
    const card = /^\/cards\/([a-zA-Z-]+)\.web\.bundle$/.exec(url.pathname)?.[1];
    // The strings of a bundle have their lengths before them, so a URL in one stays as long as it was.
    if (card === 'basic-element-text-extra-font-family') {
      return {
        text: Buffer.from(
          readFileSync(cardFile(card), 'latin1').replace(
            /file:\/\/\/[\w./-]*PressStart2P-Regular\.\w+\.ttf/g,
            (from) => `${CARD_FONT}?`.padEnd(from.length, '-'),
          ),
          'latin1',
        ),
        type: 'application/octet-stream',
      };
    }
    if (card !== undefined) return { file: cardFile(card) };
    return undefined;
  },
  async prepare() {
    session.listen(watchWorkers);
    await tapEngineWorkers();
  },
  async run() {
    check(
      await evaluate<boolean>(
        `!self.crossOriginIsolated && typeof SharedArrayBuffer === 'undefined'`,
      ),
      'the page is not cross-origin isolated',
    );
    for (const [name, steps] of selected) await runCard(name, steps);
    if (only === undefined || only === LONG_LIST) await checkLongLists();
    if (only === undefined || only === 'warm-up') await checkWarmUp();
  },
});
