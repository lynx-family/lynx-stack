// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Compiled ReactLynx cards in a real Chrome: `LynxViewElement` fetches the
// card's `.web.bundle`, the engine's Worker boots its main-thread script, the BTS
// Worker runs its app code, and what the card changes reaches the page.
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
// Then two views of the split-chunk card in one `lynx-group-id`: one BTS
// Worker, each card with its own `lynx` and errors, one store of
// shared data, and what the first view's removal ends and leaves.
//
// And the warm-up of the engine's Worker (`ts/engine-worker/warm-up.ts`): that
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
// `--card <name>` runs one card, `--card group`, `--card warm-up` and `--card
// long-list` those; a card without an entry is opened with no step of its own,
// which checks its load, its two realms and that it reports no `error` event.
//
// The server sends no `Cross-Origin-Opener-Policy` or
// `Cross-Origin-Embedder-Policy` header. The check attaches to the BTS Worker and
// to the engine's (`engine-tap.ts`) over the DevTools protocol, and asserts in each
// that it is not cross-origin isolated and has no `SharedArrayBuffer`, and that
// the BTS Worker ends and the engine is freed when the view is removed. A card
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
  wav,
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
const LONG_LIST = 'long-list';
const SNAP_LIST = 'long-list-snap';
const SHORT_ROWS_LIST = 'long-list-short-rows';
const SHORT_ROW = 60;
const SPLIT = 'config-splitchunk-split-by-experience';
const MODULES = 'api-nativemodules-call';
const LAZY = 'config-lazy-component-bindtap.web.bundle';
const INVOKE = 'basic-ref-main-invoke-ui-method';
const ANIMATE = 'api-animate';
const ANIMATION_EVENT = 'api-animation-event';
const FALLBACK = 'api-frame-inner';
const PAINT = 'web-core-wasm-paint';
const LIST = 'web-core-wasm-list';
const SCROLL = 'web-core-wasm-scroll';
const OVERLAY = 'web-core-wasm-overlay';
const SKIPPED = 'web-core-wasm-skipped';
const MEDIA = 'web-core-wasm-media';
const WEIGHT = 'web-core-wasm-weight';
const ANIMATION = 'web-core-wasm-animation';
/** The cards of `packages/web-platform/web-core-wasm-fixtures`. */
const OWN = new Set([
  'web-core-wasm-nested-text',
  PAINT,
  LIST,
  SCROLL,
  OVERLAY,
  SKIPPED,
  MEDIA,
  WEIGHT,
  ANIMATION,
]);
const roboto = path.resolve(
  crate,
  '../web-core-engine/tests/fixtures/Roboto-Regular.ttf',
);
const ahem = path.resolve(crate, '../web-core-engine/tests/fixtures/Ahem.ttf');
// macOS only: the repository has no font with Chinese punctuation.
const han = '/System/Library/Fonts/Hiragino Sans GB.ttc';

const pressStart = path.resolve(
  crate,
  '../web-core-e2e/resources/PressStart2P-Regular.ttf',
);

const PINK = 'rgb(255, 192, 203)';
const GREEN = 'rgb(0, 128, 0)';
const RED = 'rgb(255, 0, 0)';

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
  | { kind: 'tap'; selector?: string }
  | { kind: 'globalEvent'; name: string; params: unknown[] }
  | { kind: 'text'; text: string }
  | { kind: 'runs'; property: string; values: string[] }
  | { kind: 'face'; alias: string; texts: string[]; fetched: string }
  | { kind: 'selectorColor'; selector: string; color: string }
  | { kind: 'scroll'; selector: string; top: number }
  | { kind: 'log'; text: string; count: number }
  /** Lynx events of this type the card logged. */
  | { kind: 'eventLog'; type: string; count: number }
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
  /** A finger moves by `by` px on `selector`, downwards where positive, and lets go at rest. */
  | { kind: 'drag'; selector: string; by: number }
  | { kind: 'scrollTop'; selector: string; top: number }
  /** `selector`, or the scroller in it, comes to this offset. */
  | { kind: 'offset'; selector: string; left: number; top: number }
  | { kind: 'call'; expression: string; result: unknown }
  | { kind: 'logObject'; property: string; value: string }
  /** A mouse press at a point of `selector`, from its top left corner. */
  | { kind: 'press'; selector: string; x: number; y: number }
  /** An edit of the focused control, as an input method makes one. */
  | { kind: 'insert'; text: string };

const CARDS: Record<string, Step[]> = {
  // Each paint-only longhand the card's sheet sets is what Chrome computes for
  // the element, and its initial value once a tap removes the class.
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
    { kind: 'tap', selector: '#child' },
    {
      kind: 'call',
      expression:
        `waitUntil(() => getComputedStyle(target('#target')).maskMode === 'match-source')`,
      result: true,
    },
    {
      kind: 'call',
      expression: painted('#target', PAINTED.map(([name]) => name)),
      result: PAINTED.map(([, , initial]) => initial),
    },
  ],
  // The scroller snaps in the engine, and Chrome gets no snap value: `#snap` rests
  // where an item meets the scroll padding (the third less its scroll
  // margin), and the pager, whose own rules snap it while the card declares
  // nothing, rests between two pages once the card declares `none`.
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
    { kind: 'tap', selector: '#pager' },
    {
      kind: 'call',
      expression:
        `waitUntil(() => getComputedStyle(target('#pager')).overscrollBehaviorX === 'contain')`,
      result: true,
    },
    {
      kind: 'call',
      expression: painted('#pager', SCROLLING),
      result: ['none', 'auto', 'contain', 'contain'],
    },
    { kind: 'scrollPages', selector: '#pager', pages: 0.7 },
    { kind: 'offset', selector: '#pager', left: 140, top: 0 },
  ],
  // A pink 100 px box, green after a tap on it, pink after a second (the tap
  // runs the handler in the BTS, whose patch reaches the main-thread script,
  // which flushes).
  'basic-bindtap': [
    { kind: 'color', color: PINK },
    { kind: 'tap' },
    { kind: 'color', color: GREEN },
    { kind: 'tap' },
    { kind: 'color', color: PINK },
  ],
  // The same, through a handler that reads the tap's `detail.x` and
  // `detail.y`.
  'basic-bindtap-detail': [{ kind: 'color', color: PINK }, { kind: 'tap' }, {
    kind: 'color',
    color: GREEN,
  }],
  // Pink, then green after the element's `sendGlobalEvent('event-test',
  // ['change'])`.
  'api-sendGlobalEvent': [
    { kind: 'color', color: PINK },
    { kind: 'globalEvent', name: 'event-test', params: ['change'] },
    { kind: 'color', color: GREEN },
  ],
  // What the page sends while the bundle is still being fetched reaches the
  // card once it runs.
  'api-updateData': [{ kind: 'color', color: GREEN }],
  // Green once the BTS effect has run.
  'api-setSharedData': [{ kind: 'color', color: GREEN }],
  // Green once the BTS's `NativeModules.bridge.call('getColor', …)` has been
  // answered by the element's `onNativeModulesCall`, the handler web-core's
  // end-to-end shell gives every view (`shell-project/index.ts`).
  'api-nativemodules-bridge-call': [{ kind: 'color', color: GREEN }],
  // Green once the page's `CustomModule`, imported in the BTS Worker, has been
  // answered by the same handler. A second module, `Probe`, is given its init
  // data and the events `sendNativeModuleEvent` sends, the first of them sent
  // before the modules are loaded, and a call the handler throws in rejects
  // with `undefined`. A NAPI module calls `onNapiModulesCall`, is answered
  // with a transferred buffer and hears `dispatchNapiModules`, and its loader
  // is on the global.
  [MODULES]: [{ kind: 'color', color: GREEN }],
  // The card shows what `sendDevtoolEvent` sent and answers it with a
  // `devtoolMessage` event of the element.
  'api-devtool-event': [
    { kind: 'text', text: 'ready' },
    {
      kind: 'call',
      expression: `new Promise((resolve) => {
        view.addEventListener('devtoolMessage', (event) => resolve({ detail: event.detail, bubbles: event.bubbles, composed: event.composed }), { once: true })
        view.sendDevtoolEvent('eventname', 'sent')
      })`,
      result: {
        detail: { type: 'PreactDevtools', data: 'sent' },
        bubbles: true,
        composed: true,
      },
    },
    { kind: 'text', text: 'sent' },
  ],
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
  // The lines a text's `layout` event named, drawn by the card: Roboto breaks
  // the text after `bind-` in the box the row's other texts leave it.
  'basic-element-text-bindlayout': [{
    kind: 'text',
    text: '{"start":5,"end":12,"ellipsisCount":0}',
  }],
  // Two texts in a face of the card's `@font-face`. The page maps the
  // fixture's `file:` URL to the file it names; the file is fetched once, and
  // the browser draws each text as wide as the engine measured it in that face.
  'basic-element-text-extra-font-family': [
    {
      kind: 'face',
      alias: 'lynx-card-font-0',
      texts: ['EXTRA FONT 0123', 'SHADOW ROOT HOST'],
      fetched: '/fonts/PressStart2P-Regular.ttf',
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
    { kind: 'tap', selector: '#update-frame-data' },
    {
      kind: 'call',
      expression:
        `inFrame((frame) => frame.querySelector('#frame-data').textContent === 'data:after')`,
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
  // Weights 500, 600, 700 and 900 over a regular file: the browser may
  // synthesize bold from 600 up, as it does on any page.
  // Animations of `opacity` and `transform` run in the browser from one
  // description, on the engine's clock; `width` comes from the engine.
  [ANIMATION]: [],
  [WEIGHT]: [
    {
      kind: 'runs',
      property: 'fontWeight',
      values: ['500', '600', '700', '900'],
    },
    {
      kind: 'runs',
      property: 'fontSynthesis',
      values: ['none', 'weight', 'weight', 'weight'],
    },
  ],
  // Bold text over a regular file: the browser synthesizes the bold, with no
  // stroke. The regular text of the card
  // above it allows no synthesis.
  'web-core-wasm-nested-text': [
    { kind: 'runs', property: 'fontSynthesis', values: ['weight', 'weight'] },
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
  // handling of it, with no message to the engine; what is typed reaches the
  // card as the component's `input`, and the text's own box shows it.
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
    { kind: 'text', text: 'xbindinput-1-1' },
  ],
  // The overlay's child is as tall as the view (400 px, less the 150 px of
  // its `calc()`).
  'basic-element-x-overlay-ng-demo': [
    { kind: 'tap', selector: '[part="page"] > * > *' },
    {
      kind: 'call',
      expression: `waitUntil(() => target('[l-top] .ani')?.offsetHeight > 0)
        .then((shown) => [shown, target('[l-top] .ani').offsetHeight])`,
      result: [true, 250],
    },
  ],
  // The code of each realm logs `navigator` and `postMessage` as `undefined`,
  // while the ones of the engine's realm stay.
  'api-global-disallowed-vars': [
    { kind: 'log', text: 'main thread: undefined, undefined', count: 1 },
    { kind: 'log', text: 'background thread: undefined, undefined', count: 1 },
  ],
  // The component of a lazy bundle drawn, green, and pink after a tap on its
  // button. The server has nothing at the URL the card fetches: the view's
  // `fetch` event is what answers it, once for the two realms that ask. The
  // view has an `auto` height: it is as tall as the fallback until the bundle
  // is answered and then as the component. The view's `browserConfig` is what
  // `SystemInfo` reports and moves no box. Then, in its main-thread realm: a
  // `wait` on a pending `lynx.fetchBundle` times out at once and the load
  // still settles, a repeat runs its callback inline, a failure is code -1
  // with its reason, and the card's own URL is answered with no request.
  'basic-lazy-component': [
    { kind: 'selectorColor', selector: '#target1', color: GREEN },
    { kind: 'tap', selector: '#target2' },
    { kind: 'selectorColor', selector: '#target1', color: PINK },
  ],
  // Green, drawn by an app whose split chunks the `fetch` event answers. The
  // card names them by `file:` URLs, for which the background Worker fires no
  // event, so the server puts one of its own in their place. Each chunk is served with a line that keeps the
  // BTS's `lynx`, a parameter and no global, for the check: a bundle and a
  // script that are not there fail with their reasons, a script outside every
  // container loads, and the card's own URL is answered with no request. The
  // page's i18n resources: a look-up of the main-thread realm finds one in the
  // call or asks the page for it, and the BTS hears of each.
  [SPLIT]: [{ kind: 'color', color: GREEN }],
  // The card's `console.log(event)` reaches the console as the event object,
  // not as text.
  'basic-element-scroll-view-event-scroll': [
    { kind: 'scroll', selector: SCROLLER, top: 50 },
    { kind: 'logObject', property: 'type', value: 'scroll' },
  ],
  // Each row logs its `uiappear` once when it is scrolled into view and its
  // `uidisappear` once when it leaves.
  'api-exposure-custom-event-handler': [
    { kind: 'log', text: 'custom-appear component-1', count: 1 },
    { kind: 'log', text: 'custom-appear component-10', count: 0 },
    { kind: 'scroll', selector: SCROLLER, top: 10_000 },
    { kind: 'log', text: 'custom-disappear component-1', count: 1 },
    { kind: 'log', text: 'custom-appear component-10', count: 1 },
    { kind: 'scroll', selector: SCROLLER, top: 0 },
    { kind: 'log', text: 'custom-disappear component-10', count: 1 },
    { kind: 'log', text: 'custom-appear component-1', count: 2 },
  ],
  // A row under the fold hears neither event until it is scrolled to.
  'api-exposure-no-fake-disappear': [
    { kind: 'selectorColor', selector: '#control', color: GREEN },
    { kind: 'color', color: GREEN },
    { kind: 'scroll', selector: SCROLLER, top: 10_000 },
    { kind: 'color', color: RED },
  ],
  // A tap calls `lynx.stopExposure()` and `lynx.resumeExposure()`, and the
  // `disexposure` global event carries the element's dataset.
  'api-exposure-stop-events-has-dataset': [
    { kind: 'log', text: 'pass:dataset2', count: 0 },
    { kind: 'tap', selector: '#button' },
    { kind: 'log', text: 'pass:dataset1', count: 1 },
    { kind: 'log', text: 'pass:dataset2', count: 1 },
  ],
  // `basic-element-scroll-view-event-scrolltolower` and `-scrolltoupper`:
  // the engine compares the offset the browser reached with the content's ends.
  'basic-element-scroll-view-event-scrolltolower': [
    { kind: 'eventLog', type: 'scrolltolower', count: 0 },
    { kind: 'scroll', selector: SCROLLER, top: 10_000 },
    { kind: 'eventLog', type: 'scrolltolower', count: 1 },
    { kind: 'scroll', selector: SCROLLER, top: 0 },
    { kind: 'eventLog', type: 'scrolltolower', count: 1 },
  ],
  'basic-element-scroll-view-event-scrolltoupper': [
    { kind: 'eventLog', type: 'scrolltoupper', count: 0 },
    { kind: 'scroll', selector: SCROLLER, top: 10_000 },
    { kind: 'eventLog', type: 'scrolltoupper', count: 0 },
    { kind: 'scroll', selector: SCROLLER, top: 0 },
    { kind: 'eventLog', type: 'scrolltoupper', count: 1 },
  ],
  // Opens at its second child.
  'basic-element-scroll-view-scroll-to-index': [{
    kind: 'scrollTop',
    selector: SCROLLER,
    top: 300,
  }],
  // One row of pages of the engine's size; the second page, reached by
  // scrolling, fires `bindchange` and stays.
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
    { kind: 'logObject', property: 'index', value: '1' },
    { kind: 'offset', selector: '.viewpager-content', left: 400, top: 0 },
  ],
  // A hundred cells in two columns, estimated at 100 px and 60 px tall when
  // built: twelve rows of 60 px, the others at the estimate, gaps of 10 px.
  // The first screen builds those the engine's region reaches, a scroll the
  // ones around the new offset. The five rows built above the window come out
  // 40 px shorter each, and the offset follows, so what the window shows stays
  // (scroll anchoring). The way back shows the first ones again; a removal
  // moves the rest. The first cell is a sticky one of one row over both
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
    { kind: 'tap', selector: '#cell-2' },
    {
      kind: 'call',
      expression: listComesTo(
        '#list',
        `rows.length === 99 && !list.querySelector('#cell-1')`,
      ),
      result: true,
    },
    {
      kind: 'call',
      expression: cellBoxes('#list', [0, 1, 2]),
      result: [[0, 0, 400, 60], [0, 70, 190, 60], [210, 70, 190, 60]],
    },
  ],
  // What the browser keeps in contents the engine skips. A cell far away: its
  // elements are the same ones when it is back, with the typed text and the
  // nested scroller's offset, and with the text the card changed meanwhile. A
  // card's own `hidden`: nothing is drawn, the typed text stays. A card's own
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
    { kind: 'tap', selector: '#rename' },
    {
      kind: 'call',
      expression:
        `new Promise((resolve) => setTimeout(() => resolve(target('#label-0').textContent), 300))`,
      result: 'old',
    },
    { kind: 'scroll', selector: '#list', top: 0 },
    {
      kind: 'call',
      expression:
        `waitUntil(() => drawn('#typed') && target('#label-0').textContent === 'new')`,
      result: true,
    },
    {
      kind: 'call',
      expression:
        `[target('#typed') === keptField, controlOf('#typed').value, target('#inner').scrollTop, target('#label-0').textContent]`,
      result: [true, 'typed', 70, 'new'],
    },
    { kind: 'call', expression: `atCentre('#boxed')`, result: 'boxed' },
    { kind: 'tap', selector: '#toggle' },
    {
      kind: 'call',
      expression: `waitUntil(() => !drawn('#boxed'))`,
      result: true,
    },
    {
      kind: 'call',
      expression:
        `[atCentre('#boxed'), controlOf('#boxed').value, target('#box').offsetHeight]`,
      result: ['box', 'boxed', 40],
    },
    { kind: 'tap', selector: '#toggle' },
    {
      kind: 'call',
      expression: `waitUntil(() => drawn('#boxed'))`,
      result: true,
    },
    {
      kind: 'call',
      expression: `[atCentre('#boxed'), controlOf('#boxed').value]`,
      result: ['boxed', 'boxed'],
    },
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
  // room of 30% past each. Its method pulls the header in, a finger the header
  // and then the footer, where the snap positions of both, which the engine
  // changes as they come into view, keep them; the card sends each back after
  // a second. 800 px tall, a header and a footer of 50 px: the content rests
  // at 290.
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
    { kind: 'offset', selector: '.refresh-view', left: 0, top: 290 },
    { kind: 'still', selector: '.refresh-view' },
    { kind: 'drag', selector: '.refresh-view', by: 90 },
    { kind: 'offset', selector: '.refresh-view', left: 0, top: 240 },
    { kind: 'offset', selector: '.refresh-view', left: 0, top: 290 },
    { kind: 'still', selector: '.refresh-view' },
    { kind: 'scroll', selector: '.scroll-view', top: 10_000 },
    { kind: 'still', selector: '.scroll-view' },
    { kind: 'drag', selector: '.refresh-view', by: -90 },
    { kind: 'offset', selector: '.refresh-view', left: 0, top: 340 },
    { kind: 'offset', selector: '.refresh-view', left: 0, top: 290 },
  ],
  // A UI method called in the main-thread realm is answered by the main
  // thread: `boundingClientRect` relative to the view with an ancestor's
  // transform in it, and a code for an unknown method and a node outside the document.
  // The scroll-view's `scrollTo` is answered; the scroll it asks for is not
  // built yet.
  [INVOKE]: [],
  // `Element.animate` of both realms runs as a browser animation of the drawn
  // element: started, paused, resumed, finished and cancelled by its name, a
  // refusal thrown in the call, and an animation ended with its element.
  [ANIMATE]: [],
  // A declared transition and a declared animation that the engine runs fire
  // web-core's events, with its `params`.
  [ANIMATION_EVENT]: [
    { kind: 'tap', selector: '#tap3' },
    { kind: 'text', text: 'animationstart animationiteration animationend' },
  ],
  // The page's `fallbackFonts` is asked for the Han characters of the card's
  // init data, which Roboto lacks and the repository's Ahem has.
  [FALLBACK]: [],
  // An overlay covers the view that holds it, wherever the view is.
  [OVERLAY]: [],
  // The elements the main thread runs: a web view's page, its messages and
  // `reload`; a sound with no node in the view, its events and what `play`
  // answers; a picture asked for by CORS, and a placeholder that stays beside a
  // source that failed; and markup that is loaded again when it changes.
  [MEDIA]: [
    { kind: 'text', text: 'picture:60x30' },
    { kind: 'text', text: 'missing' },
    {
      kind: 'call',
      expression:
        `waitUntil(() => target('#missing').src.endsWith('/media/placeholder.svg'))`,
      result: true,
    },
    {
      kind: 'call',
      expression:
        `[target('#picture'), target('#missing')].map((e) => [new URL(e.src).pathname, e.crossOrigin])`,
      result: [['/media/picture.svg', 'anonymous'], [
        '/media/placeholder.svg',
        null,
      ]],
    },
    { kind: 'text', text: 'drawing' },
    { kind: 'text', text: 'message:hello from the frame' },
    { kind: 'text', text: 'frame' },
    {
      kind: 'call',
      expression:
        `[sizesOf('[l-root] iframe'), sizesOf('#drawing'), view.shadowRoot.querySelector('audio')]`,
      result: [[[100, 50]], [[20, 20]], null],
    },
    { kind: 'tap', selector: '#redraw' },
    {
      kind: 'call',
      expression: `waitUntil(() => target('#drawing').offsetWidth === 40)`,
      result: true,
    },
    { kind: 'tap', selector: '#play' },
    { kind: 'text', text: 'play:{"currentSrcID":"tone","loadingSrcID":""}' },
    { kind: 'text', text: 'loading' },
    { kind: 'text', text: 'success' },
    { kind: 'text', text: 'state:' },
    { kind: 'tap', selector: '#reload' },
    { kind: 'text', text: 'reload:' },
    {
      kind: 'call',
      expression:
        `waitUntil(() => (target('#log').textContent.match(/message:/g) ?? []).length === 2)`,
      result: true,
    },
  ],
  // `api-invoke-success`, `api-invoke-fail`: a UI method called through the
  // BTS's `SelectorQuery`, whose `success` and `fail` turn the result green.
  'api-invoke-success': [
    { kind: 'selectorColor', selector: '#result', color: PINK },
    { kind: 'tap' },
    { kind: 'selectorColor', selector: '#result', color: GREEN },
  ],
  'api-invoke-fail': [
    { kind: 'selectorColor', selector: '#result', color: PINK },
    { kind: 'tap' },
    { kind: 'selectorColor', selector: '#result', color: GREEN },
  ],
};

const pageScript = String.raw`
import { addEngineFont } from '/dist/runtime/fonts.js'
window.addEngineFont = addEngineFont
${ENGINE_TAP}
window.errorEvents = []
window.consoleErrors = []
const logError = console.error
console.error = (...values) => { consoleErrors.push(values.map(String).join(' ')); logError(...values) }
window.loads = 0
document.addEventListener('error', (event) => {
  if (event.detail === undefined) return
  errorEvents.push(String(event.detail.error?.message) + ' (' + String(event.detail.fileName) + ')')
}, true)
document.addEventListener('load', (event) => {
  if (event.target instanceof HTMLElement && event.target.localName === '${lynxViewTag}') loads += 1
}, true)
window.fontFetches = []
const pageFetch = window.fetch
window.fetch = (input, init) => {
  const file = /^file:.*\/(PressStart2P-Regular)\.\w+\.ttf$/.exec(String(input))
  if (file === null) return pageFetch(input, init)
  const url = '/fonts/' + file[1] + '.ttf'
  fontFetches.push(url)
  return pageFetch(url, init)
}
await addEngineFont('Roboto', '/fonts/Roboto-Regular.ttf')
await import('/dist/client/index.js')
window.openCard = (name, { id = 'view', group, scope, frames = 0, label = '水火', fallback = () => fallbackAnswer } = {}) => {
  // The first of the frames below shows the framing card again, for a frame in a frame.
  let framesInside = frames
  const view = document.createElement('${lynxViewTag}')
  view.id = id
  view.lynxGroupId = group
  view.lynxGroupScope = scope
  view.url = '/cards/' + name + '.web.bundle'
  // The handler web-core's end-to-end shell gives every view.
  view.onNativeModulesCall = (method, data, moduleName) => {
    if (method === 'fail') throw new Error('the page fails')
    if (method === 'getColor' && (moduleName === 'bridge' || moduleName === 'CustomModule')) return data.color
  }
  if (name === 'basic-lazy-component') {
    view.browserConfig = { pixelRatio: 3, pixelWidth: 1234 }
    view.setAttribute('height', 'auto')
    view.style.height = 'auto'
  }
  // Nothing is served at the URL the card's lazy bundle or its frame has.
  view.addEventListener('fetch', (event) => {
    const { pathname } = new URL(event.request.url)
    fetches.push(pathname)
    if (pathname.startsWith('/dist/config-lazy-component-')) event.respondWith(lazyBundle.then(() => fetch(pathname.replace('/dist/', '/containers/'))))
    // A nested view's event reaches the listener too.
    if (pathname === '/dist/api-frame-inner.web.bundle') {
      const card = framesInside > 0 ? 'api-frame-data-update' : 'api-frame-inner'
      framesInside -= 1
      event.respondWith(fetch('/cards/' + card + '.web.bundle'))
    }
    if (pathname.startsWith('/chunks/')) event.respondWith(fetch('/split/' + pathname.split('/').pop()))
  })
  if (name === 'basic-vw-vh-unit') Object.assign(view, { transformVW: true, transformVH: true }).setAttribute('height', 'auto')
  if (name === 'basic-element-image-src') view.resolveResource = (src) => '/resolved/' + src.split('/').pop()
  if (name === 'api-frame-inner' || frames > 0) {
    view.initData = { label }
    view.globalProps = { message: 'latin' }
    if (fallback !== undefined && fallback !== null) {
      view.fallbackFonts = (request) => {
        fallbackRequests.push(request)
        return fallback(request)
      }
    }
  }
  if (name === 'api-updateData') {
    whenRendering(view, () => {
      view.updateData({ mockData: 'updatedData' })
      view.updateGlobalProps({ early: true })
      view.sendGlobalEvent('early', [])
      view.updateI18nResources([i18n('de', 'hallo')], i18n('de').options)
    })
    view.addEventListener('fetch', (event) => event.respondWith(new Promise((resolve) => setTimeout(resolve, 100)).then(() => fetch(event.request))))
  }
  view.initI18nResources = [i18n('en', 'hello')]
  if (name === 'api-nativemodules-call') {
    view.nativeModulesMap = {
      CustomModule: module("export default (modules, call) => ({ async getColor(data, callback) { callback(await call('getColor', data)) } })"),
      Probe: module("export default (modules, call, context) => { self.probe = { modules, call, initData: context.initData, events: [] }; context.setEventHandler((data) => self.probe.events.push(data)) }"),
    }
    view.napiModulesMap = {
      echo: module("export default (modules, call, listen) => ({ call, heard: new Promise(listen) })"),
    }
    view.onNapiModulesCall = (method, data, moduleName, element, dispatch) => {
      setTimeout(() => dispatch('dispatched'), 0)
      const buffer = new ArrayBuffer(4)
      return { data: { method, data, moduleName, own: element === view, buffer }, transfer: [buffer] }
    }
    view.nativeModulesInitData = { Probe: { when: new Date(0) } }
    whenRendering(view, () => view.sendNativeModuleEvent('Probe', 'early'))
  }
  document.body.append(view)
  return true
}
const module = (text) => URL.createObjectURL(new Blob([text], { type: 'text/javascript' }))
// The instance exists once its card is fetched.
const whenRendering = (view, run) => view.addEventListener('fetch', () => setTimeout(run, 0), { once: true })
window.i18n = (locale, text) => ({ options: { locale, channel: '1', fallback_url: '' }, resource: { text } })
window.fallbackRequests = []
const fallbackAnswer = new Promise((resolve) => { window.answerFallback = resolve })
window.fontBytes = async (name) => new Uint8Array(await (await pageFetch('/fonts/' + name)).arrayBuffer())
window.fetches = []
const lazyBundle = new Promise((resolve) => { window.answerLazyBundle = resolve })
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
<style>body { margin: 0 } ${lynxViewTag} { position: absolute; left: 0; top: 0; width: 400px; height: 400px }</style>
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
<style>body { margin: 0 } ${lynxViewTag} { position: absolute; width: 400px; height: 400px }</style>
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
  await addEngineFont('Roboto', '/fonts/Roboto-Regular.ttf')
  if (new URLSearchParams(location.search).get('mode') === 'first') draw()
  await import('/dist/client/index.js')
  window.ready = true
</script>
</body></html>`;

interface WorkerTarget {
  url: string;
  sessionId: string;
  detached: boolean;
}

const workers: WorkerTarget[] = [];
/** The BTS Workers started since the first `from` Workers. */
const backgroundsSince = (from: number): WorkerTarget[] =>
  workers.slice(from).filter((worker) =>
    worker.url.includes('/dist/background/')
  );
/** What the cards' scripts logged, one line per call, for the card being run. */
let logs: string[] = [];
/** The first line of what each Worker threw and nothing caught, for the group's cards. */
let uncaught: string[] = [];
/** The own properties the console previews of every object logged, one record per object argument. */
let loggedObjects: Record<string, string | undefined>[] = [];

function watchWorkers(event: DevToolsEvent): void {
  if (event.method === 'Target.attachedToTarget') {
    const info = event.params['targetInfo'] as { type: string; url: string };
    const sessionId = event.params['sessionId'] as string;
    // The decode worker is the document's and no card's.
    if (info.type !== 'worker' || info.url.includes('/dist/decode-worker/')) {
      return;
    }
    workers.push({ url: info.url, sessionId, detached: false });
    // A view that is removed at once may have ended it already.
    session.send('Runtime.enable', {}, sessionId).catch(() => {});
  } else if (event.method === 'Target.detachedFromTarget') {
    const sessionId = event.params['sessionId'] as string;
    for (const worker of workers) {
      if (worker.sessionId === sessionId) worker.detached = true;
    }
  } else if (event.method === 'Runtime.consoleAPICalled') {
    const args = event.params['args'] as {
      value?: unknown;
      description?: string;
      preview?: { properties: { name: string; value?: string }[] };
    }[];
    for (const { preview } of args) {
      if (preview !== undefined) {
        loggedObjects.push(
          Object.fromEntries(
            preview.properties.map(({ name, value }) => [name, value]),
          ),
        );
      }
    }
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
    uncaught.push(details.exception?.description?.split('\n')[0] ?? '');
    console.error(
      `  worker exception: ${
        details.exception?.description ?? details.text ?? ''
      }`,
    );
  }
}

/** Presses `at` of `selector`, from its top left corner, its middle without one. */
async function tap(
  selector: string,
  at?: { x: number; y: number },
): Promise<void> {
  const box = await evaluate<{ x: number; y: number } | null>(
    `(() => { const t = target(${
      JSON.stringify(selector)
    }); if (t === null) return null; const r = t.getBoundingClientRect(); const at = ${
      JSON.stringify(at ?? null)
    } ?? { x: r.width / 2, y: r.height / 2 }; return { x: r.left + at.x, y: r.top + at.y } })()`,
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
    case 'selectorColor': {
      const selector = step.kind === 'color' ? '#target' : step.selector;
      const element = `target(${JSON.stringify(selector)})`;
      await waitFor(
        `(() => { const t = ${element}; return t !== null && getComputedStyle(t).backgroundColor === ${
          JSON.stringify(step.color)
        } })()`,
        `${card}: ${selector} to be ${step.color} (it is ${await evaluate<
          string
        >(`String(${element} && getComputedStyle(${element}).backgroundColor)`)})`,
      );
      return;
    }
    case 'tap':
      await tap(step.selector ?? '#target');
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
    case 'drag': {
      const at = await evaluate<{ x: number; y: number }>(
        `(({ left, top, width, height }) => ({ x: left + width / 2, y: top + height / 4 }))(target(${
          JSON.stringify(step.selector)
        }).getBoundingClientRect())`,
      );
      await session.send('Emulation.setTouchEmulationEnabled', {
        enabled: true,
        maxTouchPoints: 1,
      });
      await swipe(at.x, at.y, 0, step.by, 400, 'rest');
      await session.send('Emulation.setTouchEmulationEnabled', {
        enabled: false,
      });
      return;
    }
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
    case 'eventLog':
    case 'log': {
      const text = step.kind === 'log' ? step.text : step.type;
      const count = (): number =>
        step.kind === 'log'
          ? logs.filter((line) => line === text).length
          : loggedObjects.filter((object) => object['type'] === text).length;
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
    case 'logObject': {
      const logged = (): boolean =>
        loggedObjects.some((object) => object[step.property] === step.value);
      const deadline = Date.now() + 5000;
      while (!logged() && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      check(
        logged(),
        `${card}: an object whose ${step.property} is ${step.value} is logged as an object: ${
          JSON.stringify(loggedObjects)
        }`,
      );
      return;
    }
    case 'globalEvent':
      await evaluate(
        `document.getElementById('view').sendGlobalEvent(${
          JSON.stringify(step.name)
        }, ${JSON.stringify(step.params)})`,
      );
      return;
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
      const drawn = await waitFor(
        `(() => { const runs = ${runs}; return runs.length === ${
          String(step.texts.length)
        } && runs.every((run) => run.family === ${
          JSON.stringify(step.alias)
        }) })()`,
        `${card}: the runs in the face ${step.alias}`,
      );
      if (!drawn) return;
      const found = await evaluate<
        { text: string; width: number | null; ink: number }[]
      >(`${runs}.map(({ text, width, ink }) => ({ text, width, ink }))`);
      check(
        JSON.stringify(found.map((run) => run.text))
          === JSON.stringify(step.texts),
        `${card}: the texts ${JSON.stringify(found)}`,
      );
      for (const run of found) {
        check(
          asWide(run) && run.ink > 0,
          `${card}: drawn ${String(run.ink)} px wide, measured ${
            String(run.width)
          } px`,
        );
      }
      const fetches = await evaluate<string[]>('fontFetches');
      check(
        JSON.stringify(fetches) === JSON.stringify([step.fetched]),
        `${card}: the file is fetched once: ${JSON.stringify(fetches)}`,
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

/** The host of an `auto` height follows the page when the component replaces its fallback, after the first screen. */
const GROWTH = 'the host to grow to the 100 px of the lazy component';

const KNOWN = new Map([
  [
    `timed out waiting for ${GROWTH}`,
    'basic-lazy-component: its background script reads __sectionMap, which web-core\'s Worker does not give a lazy component of this engine version; the rest of this card is not checked',
  ],
]);

async function checkGrowth(): Promise<boolean> {
  const before = await evaluate<{ host: number; fallback: number }>(
    `({ host: heightOf(document.getElementById('view')), fallback: heightOf(target('#fallback')) })`,
  );
  check(
    before.fallback > 0 && before.host > 0 && before.host < 100,
    `the host is as tall as the fallback: ${JSON.stringify(before)}`,
  );
  await evaluate(`void answerLazyBundle()`);
  return await waitFor(
    `heightOf(document.getElementById('view')) === 100`,
    GROWTH,
  );
}

/** Evaluates in one of a card's two realms. */
type Evaluate = <T>(expression: string) => Promise<T>;

interface BundleInfo {
  url: string;
  code: number;
  error_msg: string;
}

/** What the realms of `basic-lazy-component`'s view answer once its component is drawn. */
async function checkLoads(): Promise<void> {
  const fetched = await evaluate<string[]>('fetches');
  check(
    JSON.stringify(fetched.slice(-2))
      === JSON.stringify([
        '/cards/basic-lazy-component.web.bundle',
        `/dist/${LAZY}`,
      ]),
    `the fetch event fires once for the card and once for its lazy bundle: ${
      JSON.stringify(fetched)
    }`,
  );

  const info = await inEngine<{ system: Record<string, unknown> }>(
    `({ system: { ratio: lynx.SystemInfo.pixelRatio, width: lynx.SystemInfo.pixelWidth, height: lynx.SystemInfo.pixelHeight } })`,
  );
  check(
    info.system['ratio'] === 3 && info.system['width'] === 1234
      && Number(info.system['height']) > 0,
    `SystemInfo reports browserConfig over the measured screen: ${
      JSON.stringify(info.system)
    }`,
  );
  const width = await evaluate<number>(
    `target('#target1').getBoundingClientRect().width`,
  );
  check(
    width === 100,
    `browserConfig's pixelRatio does not reach layout: a 100px box is ${
      String(width)
    } px wide`,
  );

  const waited = await inEngine<
    { first: BundleInfo; later: BundleInfo; repeat: string[]; elapsed: number }
  >(
    `(async () => {
      const url = '/containers/config-lazy-component-css.web.bundle'
      const handle = lynx.fetchBundle(url)
      const began = performance.now()
      const first = handle.wait(5)
      const elapsed = performance.now() - began
      const later = await new Promise((resolve) => handle.then(resolve))
      const repeat = []
      lynx.fetchBundle(url).then((info) => repeat.push('callback ' + info.code))
      repeat.push('returned')
      return { first, later, repeat, elapsed }
    })()`,
  );
  check(
    waited.first.code === -2
      && waited.first.error_msg
        === `ResponsePromise wait timeout after 5 seconds for url: ${waited.first.url}`
      && waited.elapsed < 1000,
    `a wait on a pending bundle answers the timeout record at once: ${
      JSON.stringify(waited)
    }`,
  );
  check(
    waited.later.code === 0,
    `the bundle a wait gave up on still settles: ${
      JSON.stringify(waited.later)
    }`,
  );
  check(
    waited.repeat.join() === 'callback 0,returned',
    `a repeat fetch runs its callback inline: ${waited.repeat.join()}`,
  );

  await checkMissingBundle('lynx', inEngine);
  await checkCardItself('lynx', 'basic-lazy-component', true, inEngine);
}

/** A card that fetches its own URL is answered with no request; `inline` is a main-thread script's, whose handle has `wait` and runs a callback in the call. */
async function checkCardItself(
  lynx: string,
  card: string,
  inline: boolean,
  run: Evaluate,
): Promise<void> {
  const before = await evaluate<number>('fetches.length');
  const own = await run<{ waited: number; events: string[] }>(
    `(async () => {
      const url = '/cards/${card}.web.bundle'
      const events = []
      const own = ${lynx}.fetchBundle(url)
      const waited = ${inline ? 'own.wait(5).code' : '(await own).code'}
      const settled = new Promise((resolve) => ${lynx}.fetchBundle(url).then((info) => { events.push('callback ' + info.code); resolve() }))
      events.push('returned')
      await settled
      return { waited, events }
    })()`,
  );
  const events = inline ? 'callback 0,returned' : 'returned,callback 0';
  check(
    own.waited === 0 && own.events.join() === events,
    `${card}: its own URL is answered at once: ${JSON.stringify(own)}`,
  );
  check(
    (await evaluate<number>('fetches.length')) === before,
    `${card}: fetching its own URL fires no fetch event`,
  );
}

async function checkMissingBundle(lynx: string, run: Evaluate): Promise<void> {
  const failed = await run<BundleInfo & { errorMsg?: string }>(
    `new Promise((resolve) => ${lynx}.fetchBundle('/containers/none.web.bundle').then(resolve))`,
  );
  // The background script reads the record of web-core's Worker, which spells it in another way.
  const reason = failed.error_msg ?? failed.errorMsg ?? '';
  check(
    failed.code === -1
      && reason.endsWith('Failed to fetch template: Not Found'),
    `a bundle that is not there is code -1 with the reason: ${
      JSON.stringify(failed)
    }`,
  );
}

/** What the BTS of the split-chunk card answers, through the `lynx` a chunk kept. */
async function checkScripts(background: WorkerTarget): Promise<void> {
  const inBackground: Evaluate = (expression) =>
    evaluate(expression, background.sessionId);
  await checkMissingBundle('cardLynx', inBackground);
  await checkCardItself('cardLynx', SPLIT, false, inBackground);
  const network = await evaluate<boolean>(
    '[WebSocket, EventSource].every((type) => Function.prototype.toString.call(type).includes("[native code]"))',
    background.sessionId,
  );
  check(
    network,
    `WebSocket and EventSource are the browser's own in the BTS Worker`,
  );
  const script = await evaluate<{ module: unknown; missing: string }>(
    `(async () => {
      const load = (url) => new Promise((resolve, reject) => cardLynx.requireModuleAsync(url, (error, value) => (error ? reject(error) : resolve(value))))
      const module = await load(self.location.origin + '/chunk.js')
      const missing = await load(self.location.origin + '/none.js').then(() => 'loaded', (error) => error.message)
      return { module, missing }
    })()`,
    background.sessionId,
  );
  check(
    JSON.stringify(script.module) === '{"answer":42,"navigator":"undefined"}',
    `a chunk outside every container runs: ${JSON.stringify(script.module)}`,
  );
  check(
    /^Failed to load .*\/none\.js, status: 404$/.test(
      script.missing,
    ),
    `a chunk that is not there names its URL: ${script.missing}`,
  );
}

/** The i18n resources of the split-chunk card's view, whose chunk keeps the BTS's `lynx`. */
async function checkI18n(background: WorkerTarget): Promise<void> {
  await evaluate(
    `void (() => {
      self.i18nHeard = []
      cardLynx.getApp().GlobalEventEmitter.addListener('onI18nResourceReady', () => i18nHeard.push(cardLynx.getNativeLynx().getI18nResource() ?? null))
    })()`,
    background.sessionId,
  );
  const look = (locale: string): Promise<unknown> =>
    inEngine(
      `_I18nResourceTranslation({ locale: '${locale}', channel: '1', fallback_url: '' })`,
    );
  same(
    await look('en'),
    { text: 'hello' },
    'a resource the page gave is answered in the call',
  );
  // Heard before the look-up, which another session makes.
  await evaluate(
    `void (window.missed = new Promise((resolve) => document.getElementById('view').addEventListener('i18nResourceMissed', (event) => resolve(event.detail), { once: true })))`,
  );
  same(
    await look('fr'),
    undefined,
    'a resource the page has not given is undefined',
  );
  same(await evaluate('missed'), {
    locale: 'fr',
    channel: '1',
    fallback_url: '',
  }, 'i18nResourceMissed carries the options');
  await evaluate(
    `document.getElementById('view').updateI18nResources([i18n('de', 'hallo'), i18n('fr', 'bonjour')], i18n('fr').options)`,
  );
  const heard = 'i18nHeard.map((resource) => resource?.text ?? null).join()';
  const deadline = Date.now() + 5000;
  while (
    (await evaluate<string>(heard, background.sessionId)) !== 'hello,,bonjour'
    && Date.now() < deadline
  ) await new Promise((resolve) => setTimeout(resolve, 20));
  same(
    await evaluate(heard, background.sessionId),
    'hello,,bonjour',
    'the BTS hears each look-up and the update',
  );
  same(await look('de'), { text: 'hallo' }, 'an added resource is found');
}

/** The page's modules in the BTS Worker. */
async function checkModules(background: WorkerTarget): Promise<void> {
  await evaluate(
    `document.getElementById('view').sendNativeModuleEvent('Probe', { late: true })`,
  );
  const probe = await evaluate<Record<string, unknown>>(
    `(async () => {
      const failed = await probe.call('fail').then(() => 'answered', (reason) => 'rejected with ' + reason)
      const echo = napiLoaderOnRT0.load('echo')
      const { buffer, ...napi } = await echo.call('hello', { a: 1 })
      Object.assign(napi, { bytes: buffer.byteLength, heard: await echo.heard })
      return { napi, keys: Object.keys(probe.modules).sort(), date: probe.initData.when instanceof Date, events: probe.events, failed }
    })()`,
    background.sessionId,
  );
  check(
    JSON.stringify(probe)
      === JSON.stringify({
        napi: {
          method: 'hello',
          data: { a: 1 },
          moduleName: 'echo',
          own: true,
          bytes: 4,
          heard: 'dispatched',
        },
        keys: [
          'CustomModule',
          'IntersectionObserverModule',
          'LynxExposureModule',
          'Probe',
          'bridge',
        ],
        date: true,
        events: ['early', { late: true }],
        failed: 'rejected with undefined',
      }),
    `the BTS Worker builds the page's modules: ${JSON.stringify(probe)}`,
  );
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

  await tap('#target');
  await waitFor(
    `target().getAnimations().some((animation) => animation.effect.getTiming().duration === 1000)`,
    'the BTS animation of a tap',
  );
  await waitFor(
    `getComputedStyle(target()).transform === 'matrix(1, 0, 0, 1, 100, 0)'`,
    'the BTS animation to end where it fills',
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

/**
 * Two views of the split-chunk card in one group, whose chunks keep each
 * card's `lynx` and timers: one BTS Worker holds two cards that share only its
 * global and the shared data, and the first one's end leaves the second
 * running.
 */
async function checkGroup(): Promise<void> {
  const before = workers.length;
  const errorsBefore = await evaluate<number>('errorEvents.length');
  for (const id of ['one', 'two']) {
    const loadsBefore = await evaluate<number>('loads');
    await evaluate(
      `openCard(${JSON.stringify(SPLIT)}, { id: '${id}', group: 7 })`,
    );
    if (
      !(await waitFor(
        `loads > ${String(loadsBefore)}`,
        `group: the load event of view ${id}`,
      ))
    ) return;
    const color =
      `getComputedStyle(document.getElementById('${id}').shadowRoot.querySelector('#target')).backgroundColor`;
    await waitFor(
      `${color} === ${JSON.stringify(GREEN)}`,
      `group: view ${id} is drawn by its app`,
    );
  }
  const ours = workers.slice(before);
  same(
    ours.map((worker) => worker.url.includes('/dist/background/')),
    [true],
    'group: one Worker, the BTS',
  );
  const background = ours[0];
  if (background === undefined) return;
  const inWorker = <T>(expression: string): Promise<T> =>
    evaluate<T>(expression, background.sessionId);
  same(
    await inWorker(`(() => {
      const [a, b] = [...cards.values()]
      self.ticks = { a: 0, b: 0 }
      self.heard = []
      self.order = []
      void (0, a.setInterval)(() => { ticks.a += 1 }, 5)
      void (0, b.setInterval)(() => { ticks.b += 1 }, 5)
      a.lynx.registerSharedDataObserver((change) => heard.push(['a', Object.keys(change)[0]]))
      b.lynx.registerSharedDataObserver((change) => heard.push(['b', Object.keys(change)[0]]))
      const value = { shared: true }
      a.lynx.setSharedData('value', value)
      return {
        cards: cards.size,
        separate: a.lynx.getApp() !== b.lynx.getApp() && a.lynx.getCoreContext() !== b.lynx.getCoreContext(),
        ids: [a, b].map(({ lynx }) => lynx.getNativeApp().id),
        same: b.lynx.getSharedData('value') === value,
        heard,
        loaders: Object.keys(self).filter((key) => key.startsWith('napiLoaderOnRT')).sort(),
        nativeConsole: self.nativeConsole === console,
      }
    })()`),
    {
      cards: 2,
      separate: true,
      ids: ['0', '1'],
      same: true,
      heard: [['a', 'value'], ['b', 'value']],
      loaders: ['napiLoaderOnRT0', 'napiLoaderOnRT1'],
      nativeConsole: true,
    },
    'group: two cards, one shared store',
  );

  // What a card reports reaches its own view; what nothing catches in the Worker reaches no view.
  await evaluate(`(() => {
    window.groupErrors = []
    for (const id of ['one', 'two']) document.getElementById(id).addEventListener('error', (event) => groupErrors.push(id + ': ' + event.detail.error.message))
  })()`);
  uncaught = [];
  await inWorker(`void (() => {
    const [a, b] = [...cards.values()]
    void (0, a.setTimeout)(() => { throw new Error('timer') }, 0)
    b.lynx.queueMicrotask(() => { throw new Error('microtask') })
    void (0, b.requestAnimationFrame)(() => { throw new Error('frame') })
    b.lynx.reportError(new Error('reported'))
    void Promise.reject(new Error('nobody'))
  })()`);
  await waitFor(`groupErrors.length >= 1`, 'group: the reported error');
  await new Promise((resolve) => setTimeout(resolve, LOG_SETTLE_MS));
  same(
    (await evaluate<string[]>('groupErrors')).map((line) =>
      line.split('\n')[0]
    ),
    ['two: Error: reported'],
    'group: a reported error reaches its own view',
  );
  same(
    uncaught.toSorted(),
    ['Error: frame', 'Error: microtask', 'Error: nobody', 'Error: timer'],
    'group: the others are the Worker\'s',
  );

  await evaluate(`document.getElementById('one').remove()`);
  const gone = Date.now() + 5000;
  const loaders =
    `Object.keys(self).filter((key) => key.startsWith('napiLoaderOnRT')).join()`;
  while (
    (await inWorker<string>(loaders)) !== 'napiLoaderOnRT1' && Date.now() < gone
  ) await new Promise((resolve) => setTimeout(resolve, 20));
  const after = await inWorker<Record<string, unknown>>(`(async () => {
    const before = { ...ticks }
    self.heard = []
    const [a, b] = [...cards.values()]
    let late = false
    void (0, a.setTimeout)(() => { late = true }, 0)
    await new Promise((resolve) => setTimeout(resolve, 100))
    b.lynx.setSharedData('value', 2)
    return { loaders: ${loaders}, a: ticks.a > before.a, b: ticks.b > before.b, late, heard, value: b.lynx.getSharedData('value') }
  })()`);
  same(
    after,
    {
      loaders: 'napiLoaderOnRT1',
      a: true,
      b: true,
      late: true,
      heard: [['a', 'value'], ['b', 'value']],
      value: 2,
    },
    'group: the timers and the observers of the first card go on, as in web-core, and so does the second',
  );
  await evaluate(`document.getElementById('two').remove()`);
  const ended = Date.now() + 5000;
  while (ours.some((worker) => !worker.detached) && Date.now() < ended) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  check(
    ours.every((worker) => worker.detached),
    'group: the BTS Worker ends with its last card',
  );
  same(
    (await evaluate<number>('errorEvents.length')) - errorsBefore,
    1,
    'group: no other error event',
  );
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
  const before = workers.length;
  const errorsBefore = await evaluate<number>('errorEvents.length');
  const loadsBefore = await evaluate<number>('loads');
  const started = Date.now();
  logs = [];
  loggedObjects = [];
  await evaluate(`openCard(${JSON.stringify(card)})`);
  if (
    !(await waitFor(
      `loads > ${String(loadsBefore)}`,
      `${card}: the load event`,
    ))
  ) return;
  console.log(`${card}: load after ${String(Date.now() - started)} ms`);
  const ours = (): WorkerTarget[] => backgroundsSince(before);
  const deadline = Date.now() + 5000;
  while (ours().length < 1 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const [background] = ours();
  check(background !== undefined, `${card}: a BTS Worker runs`);
  const isolation = `[self.crossOriginIsolated, typeof SharedArrayBuffer]`;
  same(
    await inEngineWorker(isolation),
    [false, 'undefined'],
    `${card}: the engine's Worker is not cross-origin isolated and has no SharedArrayBuffer`,
  );
  if (background !== undefined) {
    // A Worker is attached before Chrome has filled its global scope.
    const filled = Date.now() + 5000;
    while (
      !(await evaluate<boolean>(
        `'crossOriginIsolated' in self`,
        background.sessionId,
      )) && Date.now() < filled
    ) await new Promise((resolve) => setTimeout(resolve, 20));
    same(
      await evaluate(isolation, background.sessionId),
      [false, 'undefined'],
      `${card}: nor is the BTS Worker`,
    );
  }
  const engine = await engineRecord();
  const lazy = card === 'basic-lazy-component';
  // Without its component the card has nothing the rest looks at.
  if (!lazy || (await checkGrowth())) {
    for (const step of steps) await runStep(card, step);
    if (lazy) await checkLoads();
  }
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
  if (card === FALLBACK) await checkFallback();
  if (card === OVERLAY) await checkOverlay();
  if (card === MODULES && background !== undefined) {
    await checkModules(background);
  }
  if (card === ANIMATION_EVENT) await checkAnimationEvent();
  if (card === ANIMATION) await checkBrowserAnimations();
  if (card === ANIMATE) await checkAnimations();
  if (card === INVOKE) await checkMethods();
  if (card === SPLIT && background !== undefined) {
    await checkScripts(background);
  }
  if (card === SPLIT && background !== undefined) await checkI18n(background);
  const errors = await evaluate<string[]>(
    `errorEvents.slice(${String(errorsBefore)})`,
  );
  check(errors.length === 0, `${card}: no error event: ${errors.join('; ')}`);
  await evaluate(`document.getElementById('view').remove()`);
  const ended = Date.now() + 5000;
  while (ours().some((worker) => !worker.detached) && Date.now() < ended) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  check(
    ours().length > 0 && ours().every((worker) => worker.detached)
      && (await inEngineWorker<number>(`${engine}.freed`)) === 1,
    `${card}: the BTS Workers end and the engine is freed when the view is removed: ${
      JSON.stringify(ours().map((w) => [w.url, w.detached]))
    }`,
  );
}

const MISSING = 'lynx-missing-font';

interface DrawnRun {
  text: string;
  family: string;
  left: number;
  /** The engine's; `null` for a loose text. */
  width: number | null;
  ink: number;
}

function asWide(
  { width, ink }: { width: number | null; ink: number },
): boolean {
  return width === null || Math.abs(width - ink) < 0.05;
}

/**
 * The first screen shows the uncovered Han text in the engine's boxes, 1 em wide
 * a character; the answer lays it out again in the answered face, as wide as the
 * browser draws it, and a second view given the same answer shares its
 * `FontFace`.
 */
async function checkFallback(): Promise<void> {
  const drawn = (view: string): string =>
    `runsOf(document.getElementById(${
      JSON.stringify(view)
    }).shadowRoot).map(({ run: _, ...drawn }) => drawn)`;
  await waitFor(
    'fallbackRequests.length === 1',
    'the page is asked for a fallback font',
  );
  const [asked] = await evaluate<Record<string, unknown>[]>('fallbackRequests');
  const load = asked?.['load'] as number;
  same(asked, {
    scripts: ['Hani'],
    characters: '',
    load,
    locale: '',
    weight: 400,
  }, 'the fallback request');
  const before = await evaluate<DrawnRun[]>(drawn('view'));
  const uncovered = before.find((run) => run.text.includes('水火'));
  check(
    uncovered !== undefined && uncovered.family === MISSING
      && asWide(uncovered),
    `before the answer the uncovered text is in boxes as wide as they were measured: ${
      JSON.stringify(uncovered)
    }`,
  );
  check(
    before.length > 1
      && before.every((run) => run === uncovered || run.family === 'Roboto'),
    `before the answer every other run is in Roboto: ${JSON.stringify(before)}`,
  );
  same(
    await evaluate(
      `[...document.fonts].filter((face) => face.family.includes(${
        JSON.stringify(MISSING)
      })).length`,
    ),
    1,
    'the page has one FontFace of the boxes',
  );
  await evaluate(
    `Promise.all([fontBytes('Roboto.woff2'), fontBytes('Ahem.ttf')]).then(answerFallback)`,
  );
  const answered = (view: string): Promise<boolean> =>
    waitFor(
      `${
        drawn(view)
      }.some((run) => run.text === '水火' && run.family.startsWith('lynx-fallback-font-'))`,
      `${view}: the text in the answered face`,
    );
  if (!(await answered('view'))) return;
  const after = await evaluate<DrawnRun[]>(drawn('view'));
  console.log(
    `${FALLBACK}: before ${JSON.stringify(uncovered)}, after ${
      JSON.stringify(after.filter((run) => run.text === '水火'))
    }`,
  );
  for (const run of after) {
    check(
      asWide(run),
      `after the answer ${
        JSON.stringify(run)
      } is drawn as wide as it was measured`,
    );
  }
  same(
    after.filter((run) => run.text !== '水火'),
    before.filter((run) => run !== uncovered),
    'the covered text keeps its runs',
  );
  await evaluate(`openCard(${JSON.stringify(FALLBACK)}, { id: 'again' })`);
  if (await answered('again')) {
    same(
      await evaluate(
        `fallbackRequests.map((request) => request.scripts.join())`,
      ),
      ['Hani', 'Hani'],
      'each load asks once',
    );
    check(
      await evaluate<boolean>(`fallbackRequests[1].load > ${String(load)}`),
      'a later load has a greater number',
    );
    const families =
      `[...document.fonts].map((face) => face.family).filter((family) => family.startsWith('lynx-fallback-font-'))`;
    check(
      (await evaluate<string[]>(families)).length === 1,
      `both views share one FontFace: ${
        JSON.stringify(await evaluate(families))
      }`,
    );
  }
  await evaluate(`document.getElementById('again').remove()`);
  // A frame in a frame: the innermost view, whose data the check replaces, asks the page's callback.
  await evaluate(
    `openCard('api-frame-data-update', { id: 'framing', frames: 1 })`,
  );
  const inner =
    `document.getElementById('framing').shadowRoot.querySelector('${lynxViewTag}')?.shadowRoot?.querySelector('${lynxViewTag}')`;
  if (
    await waitFor(
      `${inner}?.shadowRoot?.querySelector('#frame-data:is([l-loose], :has([l-run]))') != null`,
      'the frame in a frame is drawn',
    )
  ) {
    await evaluate(`void ${inner}.updateData({ label: '水。」火' })`);
    const innerRuns = `runsOf(${inner}.shadowRoot)`;
    await waitFor(
      `${innerRuns}.some((run) => run.text === '水' && run.family.startsWith('lynx-fallback-font-')) && ${innerRuns}.some((run) => run.text === '。」' && run.width === 32)`,
      'the text of a frame in a frame in the answered face, its uncovered punctuation 1 em a character',
    );
    check(
      await evaluate<boolean>(
        `${innerRuns}.every(({ width, ink }) => width === null || Math.abs(ink - width) < 0.05)`,
      ),
      'adjacent full-width punctuation is drawn at the width it was measured',
    );
    const loads = await evaluate<number[]>(
      `fallbackRequests.map((request) => request.load)`,
    );
    check(
      loads.length === 3 && new Set(loads).size === 3
        && loads.every((number, index) =>
          index === 0 || number > (loads[index - 1] ?? 0)
        ),
      `the frame asks once, under its own load: ${JSON.stringify(loads)}`,
    );
  }
  await evaluate(`document.getElementById('framing').remove()`);
  same(
    await evaluate(
      `consoleErrors.filter((line) => line.includes('no registered font'))`,
    ),
    [],
    'text the callback gave a font for logs no error',
  );
  await checkMissingFonts(drawn);
}

/** Text that ends without a font logs one error, whatever the page's callback did, and is drawn in the engine's boxes, 1 em each. */
async function checkMissingFonts(
  drawn: (view: string) => string,
): Promise<void> {
  const remedies =
    'register one with addEngineFont or an @font-face rule whose source is a TrueType or OpenType file, or give the view a fallbackFonts callback that answers with one. '
    + 'Without it the text is shown as boxes, 1 em wide each.';
  const message = (scripts: string): string =>
    `<${lynxViewTag}> no registered font covers the text in ${scripts} at weight 400: ${remedies}`;
  const cases: [string, string, string, string, string][] = [
    ['no callback', '水火', 'null', 'Hani', ''],
    [
      'a callback without a font',
      '水火',
      '() => Promise.resolve([])',
      'Hani',
      '',
    ],
    [
      'a callback whose file is refused',
      '水火',
      `() => fontBytes('Roboto.woff2').then((font) => [font])`,
      'Hani',
      '',
    ],
    [
      'a callback that rejects',
      '水火',
      `() => Promise.reject(new Error('no answer'))`,
      'Hani',
      ' Error: no answer',
    ],
    ['Arabic', 'مرحبا', 'null', 'Arab', ''],
    ['emoji', '😀❤️', 'null', 'Zsye (😀❤)', ''],
  ];
  for (const [name, label, fallback, scripts, cause] of cases) {
    const from = await evaluate<number>('consoleErrors.length');
    await evaluate(
      `openCard(${JSON.stringify(FALLBACK)}, { id: 'missing', label: ${
        JSON.stringify(label)
      }, fallback: ${fallback} })`,
    );
    await waitFor(
      `consoleErrors.length > ${String(from)}`,
      `${name}: an error`,
    );
    await new Promise((resolve) => setTimeout(resolve, LOG_SETTLE_MS));
    same(await evaluate(`consoleErrors.slice(${String(from)})`), [
      message(scripts) + cause,
    ], `${name}: one error that names the scripts and the remedies`);
    const run = (await evaluate<DrawnRun[]>(drawn('missing'))).find((
      { text },
    ) => text.includes(label));
    check(
      run !== undefined && run.family === MISSING && asWide(run),
      `${name}: drawn in boxes, as wide as they were measured: ${
        JSON.stringify(run)
      }`,
    );
    await evaluate(`document.getElementById('missing').remove()`);
  }
  const from = await evaluate<number>('consoleErrors.length');
  await evaluate(
    `openCard('api-frame-data-update', { id: 'missing', frames: 0, fallback: null })`,
  );
  const inner =
    `document.getElementById('missing').shadowRoot.querySelector('${lynxViewTag}')`;
  if (
    await waitFor(
      `${inner}?.shadowRoot?.querySelector('#frame-data:is([l-loose], :has([l-run]))') != null`,
      'the frame is drawn',
    )
  ) {
    await evaluate(`void ${inner}.updateData({ label: '水火' })`);
    await waitFor(
      `consoleErrors.length > ${String(from)}`,
      'a frame: an error',
    );
    await new Promise((resolve) => setTimeout(resolve, LOG_SETTLE_MS));
    same(await evaluate(`consoleErrors.slice(${String(from)})`), [
      message('Hani'),
    ], 'a view inside a frame logs one error');
  }
  await evaluate(`document.getElementById('missing').remove()`);
}

type Box = [left: number, top: number, width: number, height: number];

/**
 * A view of 200 by 300 px in a scroller of a page that scrolls: the open
 * overlay has the view's rectangle there, after both scrolled and after the
 * view was resized; what lies outside the view, over it or beside it, is
 * neither covered nor blocked.
 */
async function checkOverlay(): Promise<void> {
  await evaluate(`(() => {
    document.getElementById('view').removeAttribute('id')
    const stage = document.createElement('div')
    stage.id = 'stage'
    stage.innerHTML = '<div id="frame" style="position: absolute; left: 60px; top: 90px; width: 260px; height: 400px; overflow: scroll"><div id="filler" style="height: 1500px"></div></div>' +
      '<button id="outside" style="position: absolute; left: 400px; top: 200px; width: 60px; height: 30px"></button><div style="height: 3000px"></div>'
    document.body.append(stage)
    window.outsideClicks = 0
    outside.onclick = () => { outsideClicks += 1 }
    openCard(${JSON.stringify(OVERLAY)})
    const view = document.getElementById('view')
    Object.assign(view.style, { left: '20px', top: '50px', width: '200px', height: '300px' })
    frame.append(view)
  })()`);
  const box = (of: string): string =>
    `(({ left, top, width, height }) => [left, top, width, height])(${of}.getBoundingClientRect())`;
  const covers = async (state: string): Promise<void> => {
    const equal = `JSON.stringify(${
      box(`document.getElementById('view')`)
    }) === JSON.stringify(${box(`target('#full')`)})`;
    await waitFor(
      equal,
      `${state}: the overlay's child has the view's rectangle`,
    );
    const [view, full, corner] = await evaluate<[Box, Box, Box]>(
      `[${box(`document.getElementById('view')`)}, ${box(`target('#full')`)}, ${
        box(`target('#corner')`)
      }]`,
    );
    console.log(
      `${OVERLAY}, ${state}: view ${JSON.stringify(view)}, child ${
        JSON.stringify(full)
      }, corner ${JSON.stringify(corner)}`,
    );
    same(
      corner,
      [view[0] + view[2] - 20, view[1] + view[3] - 20, 20, 20],
      `${state}: the corner is at the view's right and bottom edge`,
    );
  };
  const clickAt = async (x: number, y: number): Promise<void> => {
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
      await session.send('Input.dispatchMouseEvent', {
        type,
        x,
        y,
        button: 'left',
        clickCount: 1,
      });
    }
  };
  const logged = (text: string): Promise<boolean> =>
    waitFor(
      `charactersOf(target('#log')).trim() === ${JSON.stringify(text)}`,
      `the card's log is "${text}"`,
    );
  if (
    !(await waitFor(`target('#open') !== null`, 'the overlay card is drawn'))
  ) return;
  await tap('#open');
  await logged('show');
  await covers('at first');
  const at =
    `(x, y) => { const v = document.getElementById('view').getBoundingClientRect(); return document.elementFromPoint(v.x + x, v.y + y)?.id }`;
  same(
    await evaluate(
      `[[-5, 10], [205, 10], [5, 10], [195, 290]].map(([x, y]) => (${at})(x, y))`,
    ),
    ['filler', 'filler', 'view', 'view'],
    'only the view is covered',
  );
  await clickAt(430, 215);
  same(
    await evaluate('outsideClicks'),
    1,
    'a button outside the view takes a click',
  );
  await evaluate(`outside.focus()`);
  same(
    await evaluate('document.activeElement.id'),
    'outside',
    'and takes the focus',
  );
  same(
    await evaluate(`target('[part="page"]').inert`),
    true,
    'the rest of the view is inert under the overlay',
  );
  await tap('#below');
  await logged('show full');
  await session.send('Input.dispatchMouseEvent', {
    type: 'mouseWheel',
    x: 180,
    y: 250,
    deltaX: 0,
    deltaY: 60,
  });
  await new Promise((resolve) => setTimeout(resolve, STILL_MS));
  same(
    await evaluate('[frame.scrollTop, scrollY]'),
    [0, 0],
    'a wheel over the overlay does not scroll the page',
  );
  await evaluate(`(frame.scrollTop = 30, scrollTo(0, 40))`);
  await covers('scrolled');
  await evaluate(`frame.scrollTop = 200`);
  await covers('half scrolled out');
  same(
    await evaluate(`document.elementFromPoint(180, 40)?.id !== 'view'`),
    true,
    'the overlay is clipped with the view by the scroller around it',
  );
  await evaluate(
    `(frame.scrollTop = 0, scrollTo(0, 0), Object.assign(document.getElementById('view').style, { width: '150px', height: '240px' }), 0)`,
  );
  await covers('resized');
  await tap('#corner');
  await logged('show full dismiss');
  same(await evaluate(`[target('#full'), target('[part="page"]').inert]`), [
    null,
    false,
  ], 'a dismissed overlay is not drawn');
  await tap('#open-through');
  await waitFor(
    `target('#small')?.offsetHeight === 30`,
    'the second overlay is shown',
  );
  await tap('#below');
  await logged('show full dismiss below');
  await tap('#small');
  await waitFor(
    `target('#small') === null`,
    'its box took the tap that closes it',
  );
  await evaluate(`document.getElementById('stage').remove()`);
  await checkOverlayOfPageHeight();
  await evaluate(`document.querySelector('${lynxViewTag}').id = 'view'`);
}

/** In a view of automatic height the open overlay is as tall as the page, also after the page grew. */
async function checkOverlayOfPageHeight(): Promise<void> {
  await evaluate(`(() => {
    openCard(${JSON.stringify(OVERLAY)})
    const view = document.getElementById('view')
    view.setAttribute('height', 'auto')
    Object.assign(view.style, { position: 'absolute', left: '20px', top: '50px', width: '200px', height: 'auto' })
  })()`);
  const covers = async (state: string): Promise<number> => {
    const box = (of: string): string =>
      `(({ left, top, width, height }) => [left, top, width, height])(${of}.getBoundingClientRect())`;
    const [view, full, corner] = [
      `document.getElementById('view')`,
      `target('#full')`,
      `target('#corner')`,
    ].map(box);
    await waitFor(
      `JSON.stringify(${view}) === JSON.stringify(${full})`,
      `${state}: the overlay's child has the view's rectangle`,
    );
    const [at, drawn] = await evaluate<[Box, Box]>(`[${view}, ${corner}]`);
    console.log(
      `${OVERLAY}, ${state}: view ${JSON.stringify(at)}, corner ${
        JSON.stringify(drawn)
      }`,
    );
    same(
      drawn,
      [at[0] + at[2] - 20, at[1] + at[3] - 20, 20, 20],
      `${state}: the corner is at the page's right and bottom edge`,
    );
    return at[3];
  };
  if (
    !(await waitFor(
      `target('#open')?.offsetHeight > 0`,
      'the overlay card of automatic height is drawn',
    ))
  ) return;
  await tap('#open');
  await waitFor(
    `target('#log')?.textContent.trim() === 'show'`,
    'its overlay is shown',
  );
  const before = await covers('automatic height');
  check(
    before > 100 && before < 400,
    `the page is shorter than the window: ${String(before)}`,
  );
  await evaluate(`target('#full').click()`);
  await evaluate(`(document.getElementById('view').style.width = '30px', 0)`);
  await waitFor(
    `document.getElementById('view').offsetHeight > ${String(before)}`,
    'the page grew',
  );
  await covers('automatic height, grown');
  await tap('#corner');
  await waitFor(`target('#full') === null`, 'a tap on the corner closes it');
  await evaluate(`document.getElementById('view').remove()`);
}

/**
 * Adjacent full-width punctuation is drawn as wide as the engine measured it.
 * The face it adds stays in the page, so this runs after the cards.
 */
async function checkPunctuation(): Promise<void> {
  const text = '他说。」然后（一、二）；「三」，完。';
  const installed = existsSync(han);
  if (installed) await evaluate(`addEngineFont('Han', '/fonts/han.ttc')`);
  await evaluate(
    `openCard(${JSON.stringify(FALLBACK)}, { id: 'punctuation' })`,
  );
  const runs = `runsOf(document.getElementById('punctuation').shadowRoot)`;
  if (
    await waitFor(`${runs}.length > 0`, 'the card for the punctuation is drawn')
  ) {
    same(
      await evaluate(`getComputedStyle(${runs}[0].run).textSpacingTrim`),
      'space-all',
      'the text-spacing-trim of a run',
    );
    if (installed) {
      await evaluate(
        `void document.getElementById('punctuation').updateData({ label: ${
          JSON.stringify(text)
        } })`,
      );
      const run = `${runs}.find(({ text }) => text.includes(${
        JSON.stringify(text)
      }))`;
      if (await waitFor(`${run} !== undefined`, 'the punctuation is one run')) {
        const drawn = await evaluate<
          { family: string; width: number | null; ink: number }
        >(`(({ family, width, ink }) => ({ family, width, ink }))(${run})`);
        console.log(`punctuation: ${JSON.stringify(drawn)}`);
        check(
          drawn.family === 'Han'
            && Math.abs(drawn.ink - 16 * text.length) < 0.05 && asWide(drawn),
          `adjacent full-width punctuation is drawn at the width it was measured: ${
            JSON.stringify(drawn)
          }`,
        );
      }
    } else {console.log(
        `punctuation: ${han} is not installed, so no width was compared`,
      );}
  }
  await evaluate(`document.getElementById('punctuation').remove()`);
}

/** A card's file: a split-chunk card has a directory of its own, beside its chunks. */
function cardFile(name: string): string {
  if (OWN.has(name)) {
    return path.resolve(
      crate,
      `../web-core-wasm-fixtures/dist/${name}/${name}.web-${name}.bundle`,
    );
  }
  return path.join(cards, name === SPLIT ? SPLIT : '', `${name}.web.bundle`);
}

const only = argument('--card');
const selected: [string, Step[]][] = only === undefined
  ? Object.entries(CARDS)
  : only === 'group' || only === 'warm-up' || only === LONG_LIST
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
    'background/index.js',
    'engine/web_core_wasm.js',
    'engine/web_core_wasm_bg.wasm',
  ],
  html: page,
  ...(selected.some(([name]) => name === 'basic-lazy-component')
    ? { known: KNOWN }
    : {}),
  metrics: { width: 800, height: 800 },
  serve(url, headers) {
    if (url.pathname === '/media/frame.html') {
      return {
        text:
          `<!doctype html><script>parent.postMessage('hello from the frame', '*')</script>`,
        type: 'text/html; charset=utf-8',
      };
    }
    if (url.pathname === '/media/tone.wav') {
      return { text: wav(0.3), type: 'audio/wav' };
    }
    if (
      url.pathname === '/media/picture.svg'
      || url.pathname === '/media/placeholder.svg'
    ) {
      return {
        text:
          '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="30"><rect width="60" height="30"/></svg>',
        type: 'image/svg+xml',
      };
    }
    if (url.pathname === '/warm-up') {
      return { text: warmUpPage, type: 'text/html; charset=utf-8' };
    }
    if (url.pathname === '/fonts/Roboto-Regular.ttf') return { file: roboto };
    if (url.pathname === '/fonts/Ahem.ttf') return { file: ahem };
    if (url.pathname === '/fonts/han.ttc') return { file: han };
    // A WOFF2 signature and nothing else: refused before the browser reads it.
    if (url.pathname === '/fonts/Roboto.woff2') {
      return { text: 'wOF2', type: 'font/woff2' };
    }
    if (url.pathname === '/fonts/PressStart2P-Regular.ttf') {
      return { file: pressStart };
    }
    if (url.pathname === '/chunk.js') {
      return {
        text: 'module.exports = { answer: 42, navigator: typeof navigator }',
        type: 'text/javascript; charset=utf-8',
      };
    }
    if (/^\/containers\/[a-z-]+\.web\.bundle$/.test(url.pathname)) {
      return { file: path.join(cards, url.pathname) };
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
    if (card === SPLIT) {
      // The strings of a bundle have their lengths before them, so the URL stays as long as it was.
      const named =
        /file:\/\/\/[^"']*?config-splitchunk-split-by-experience\//g;
      return {
        text: Buffer.from(
          readFileSync(cardFile(card), 'latin1').replace(
            named,
            (from) =>
              `http://${String(headers.host)}/chunks/`.padEnd(from.length, '/'),
          ),
          'latin1',
        ),
        type: 'application/octet-stream',
      };
    }
    if (card !== undefined) return { file: cardFile(card) };
    const chunk = /^\/split\/([\w.-]+\.js)$/.exec(url.pathname)?.[1];
    if (chunk !== undefined) {
      return {
        text:
          `self.cardLynx = lynx;(self.cards ??= new Map()).set(lynx, { lynx, setTimeout, setInterval, requestAnimationFrame });${
            readFileSync(path.join(cards, SPLIT, chunk), 'utf8')
          }`,
        type: 'text/javascript; charset=utf-8',
      };
    }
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
    if (only === undefined || only === 'group') await checkGroup();
    if (only === undefined || only === LONG_LIST) await checkLongLists();
    if (only === undefined || only === FALLBACK) await checkPunctuation();
    if (only === undefined || only === 'warm-up') await checkWarmUp();
  },
});
