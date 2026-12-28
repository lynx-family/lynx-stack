// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The engine on the page's thread, in a real Chrome: how a view's hidden frame
// is made and removed (`ts/runtime/engine-realm.ts`), the WebAssembly instance
// the views share (`ts/runtime/engine-instance.ts`), and when what the engine
// sends is in the document (`ts/runtime/microtask-delivery.ts`).
//
//   pnpm turbo build --filter @lynx-js/web-core-wasm
//   node scripts/engine-realm-check.ts [--chrome <path>] [--measure]
//
// The card is `web-core-wasm-page`; what a case needs beside it is made in the
// engine's realm through the Element PAPI (`inEngine`). Checked:
//
// - Three views created in one task, and one of them removed; they run on one
//   instance, which holds their font once.
// - A view removed at each of 25 instants of its boot, then another created: no
//   error, frame or Worker left. What a script throws is the `error` event's.
// - An engine is freed once: of a view that gets another card, that failed to
//   start, and that was removed, with its frame, while it ran or booted.
// - The instance's memory after 20 views, one after another, is no larger than
//   after the third.
// - The timers and frames of a removed view's main-thread script end, and
//   so does its background Worker.
// - An engine error, by a message the engine cannot read and by an error the
//   engine throws, ends its own view, and the next one runs on the same instance.
// - After a trap a running view of the instance answers an event, and the next
//   view runs on a new one; also where the card caught what the call threw.
// - When what a card's listener changes is in the document.
// - No message is handled inside the application of a flush: a focused field
//   that a flush removes reports its `blur` after it.
// - The control and the engine have the same value where both post in one
//   task: a composition ended by a flush with a script's value in the next
//   flush, and three edits in one script (`docs/text-field.md`).
// - `lynx.module(name)` of the main-thread script reads the element's
//   `mainThreadModules` at each call and returns the page's own object.
// - Answers about several pictures in one task cause one flush, then the `load`
//   events in the order of the answers.
// - A page whose Content-Security-Policy allows scripts by a nonce and
//   WebAssembly, and no `eval`: the card is drawn, a syntax error reported.
// - The names of a card's main-thread script, with and without such a policy:
//   what they are, a replaced one, and new global props on both threads.
// - A Lynx XML card with a `<page>` and a main-thread script: web-core's
//   lowering loads the script with `__LoadLepusChunk(name)`.
// - What an inspector reads of the engine (`src/binding/inspect.rs`), and its
//   edits through `RealmCalls`, drawn without a flush of the card's.
//
// `--measure` also prints how many refused characters a frame painted
// (`docs/text-field.md`).

import { encodeLynxXML } from '@lynx-js/web-core/encode';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { DevToolsEvent } from './chrome.ts';
import {
  check,
  evaluate,
  lynxViewTag,
  runCheckPage,
  same,
  session,
  waitFor,
} from './chrome-check.ts';
import { ENGINE_TAP, inEngine } from './engine-tap.ts';
import { readMatchedStyles } from '../ts/shared/matched-styles.ts';

const CARD = 'web-core-wasm-page';
const packages = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..',
);
const bundle = path.join(
  packages,
  `web-core-wasm-fixtures/dist/${CARD}/${CARD}.web-${CARD}.bundle`,
);
const roboto = path.join(
  packages,
  'web-core-engine/tests/fixtures/Roboto-Regular.ttf',
);
if (!existsSync(bundle)) {
  throw new Error(
    'the card is missing: run `pnpm turbo build --filter @lynx-js/web-core-wasm-fixtures` first',
  );
}

function encodeXml(xml: string): Uint8Array {
  const encoded = encodeLynxXML(xml);
  if (!encoded.success) throw new Error(encoded.message);
  return encoded.buffer;
}

const bad = encodeXml(
  '<lynx engine-version="4.2"><script thread="main">let = = 1</script></lynx>',
);

/** The Lynx names a card has as globals, but for the Element PAPI. */
const LYNX_NAMES = [
  '__globalProps',
  'SystemInfo',
  'lynx',
  '__OnLifecycleEvent',
  '__LoadLepusChunk',
  '_AddEventListener',
  '_ReportError',
  '_SetSourceMapRelease',
  '_I18nResourceTranslation',
  '__QueryComponent',
  '__LoadStyleSheet',
  '__AdoptStyleSheet',
  '__Card__',
];

/** A card that keeps what its own code reads, for `checkNames`. */
const names = encodeXml(`<lynx engine-version="4.2"><script thread="main">
const thrown = (run) => { try { run(); return 'nothing' } catch (error) { return error.name } }
globalThis.atStart = {
  absent: ${
  JSON.stringify(LYNX_NAMES)
}.filter((name) => globalThis[name] === undefined),
  same: lynx === globalThis.lynx && SystemInfo === globalThis.SystemInfo && __Card__ === globalThis.__Card__,
  modules: typeof NativeModules,
  undefinedNames: [typeof navigator, typeof postMessage, typeof window],
  navigator: thrown(() => { navigator = 1 }),
  postMessage: thrown(() => { postMessage = 1 }),
  window: thrown(() => { window = 1 }),
  receiver: typeof this,
}
globalThis.props = () => __globalProps
lynx.getJSContext().addEventListener('props', ({ data }) => { globalThis.backgroundProps = data })
const createView = __CreateView
globalThis.created = 0
globalThis.__CreateView = (...values) => { created += 1; return createView(...values) }
globalThis.renderPage = () => {
  const page = __CreatePage('0', 0)
  __AppendElement(page, __CreateView(0))
}
</script><script thread="background">
const app = lynx.getApp()
app.updateGlobalProps = (props) => {
  lynx.__globalProps = props
  lynx.getCoreContext().dispatchEvent({ type: 'props', data: lynx.__globalProps })
}
</script></lynx>`);
/** The header of `bad`, then a section of scripts (3) with one byte of content. */
const broken = Uint8Array.from([
  ...bad.subarray(0, 12),
  ...[3, 0, 0, 0],
  ...[1, 0, 0, 0],
  ...[7],
]);

const markupPage = encodeXml(
  `<lynx engine-version="4.2"><page><view id="drawn" style="width: 30px; height: 20px"/></page><script thread="main">globalThis.ran = (globalThis.ran ?? 0) + 1</script></lynx>`,
);

const NONCE = 'bm9uY2U=';
const POLICY =
  `script-src 'nonce-${NONCE}' 'strict-dynamic' 'wasm-unsafe-eval'; object-src 'none'; base-uri 'none'`;

const pageScript = (tap: string): string =>
  String.raw`
${tap}
window.errors = []
document.addEventListener('error', (event) => {
  if (event.detail !== undefined) errors.push([event.target.id, String(event.detail.error?.message)])
}, true)
window.loads = []
document.addEventListener('load', (event) => { if (event.target.localName === '${lynxViewTag}') loads.push(event.target.id) }, true)
const { addEngineFont } = await import('/dist/runtime/fonts.js')
await addEngineFont('Roboto', '/roboto.ttf')
await import('/dist/client/index.js')
window.openCard = (id, url = '/card.web.bundle') => {
  const view = document.createElement('${lynxViewTag}')
  view.id = id
  view.style.cssText = 'display: block; width: 300px; height: 200px'
  view.url = url
  document.body.append(view)
  return view
}
window.pictureOf = (turn) => 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="' + (10 + turn) + '" height="10"/>')
window.ready = true
`;

const html = (script: string, attributes = ''): string =>
  `<!doctype html><html><head><meta charset="utf-8"><style>body { margin: 0 }</style></head>
<body><script type="module" ${attributes}>${script}</script></body></html>`;

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));
const open = async (...ids: string[]): Promise<void> => {
  await evaluate(`void ${JSON.stringify(ids)}.forEach((id) => openCard(id))`);
  await waitFor(
    `${JSON.stringify(ids)}.every((id) => loads.includes(id))`,
    `the views ${ids.join()} are drawn`,
  );
};
const close = (...ids: string[]): Promise<void> =>
  evaluate(
    `(${
      JSON.stringify(ids)
    }.forEach((id) => document.getElementById(id)?.remove()), loads.length = 0, void 0)`,
  );
const forget = (): Promise<void> =>
  evaluate(`(engines.length = loads.length = errors.length = 0, void 0)`);

const liveWorkers = new Map<string, string>();
function watch(event: DevToolsEvent): void {
  if (event.method === 'Target.attachedToTarget') {
    const { type, url } = event.params['targetInfo'] as {
      type: string;
      url: string;
    };
    // The decode worker is the document's and outlives every view.
    if (type === 'worker' && !url.includes('/dist/decode-worker/')) {
      liveWorkers.set(event.params['sessionId'] as string, url);
    }
  } else if (event.method === 'Target.detachedFromTarget') {
    liveWorkers.delete(event.params['sessionId'] as string);
  }
}
async function workersEnd(what: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (liveWorkers.size > 0 && Date.now() < deadline) await sleep(20);
  same([...liveWorkers.values()], [], `${what}: no Worker is left`);
}

async function checkTogether(): Promise<void> {
  await open('one', 'two', 'three');
  same(
    await evaluate(
      `[engines.length, new Set(engines.map(({ frame }) => frame.contentWindow)).size, errors]`,
    ),
    [3, 3, []],
    'three views created in one task have a realm each',
  );
  same(
    await evaluate(
      `[instances.length, engines.map(({ instance }) => instance), new Set(engines.map(({ pointer }) => pointer)).size]`,
    ),
    [1, [0, 0, 0], 3],
    'and an engine each, of one WebAssembly instance',
  );
  same(
    await evaluate(`fontFiles`),
    [1],
    'which holds the bytes of their one font once',
  );
  same(
    await evaluate(
      `engines.map(({ view }) => view.shadowRoot.querySelectorAll('[l-run], [l-loose]').length > 0)`,
    ),
    [true, true, true],
    'and each is drawn',
  );
  await close('two');
  await sleep(100);
  same(
    await inEngine(`typeof __GetPageElement`, 'three'),
    'function',
    'the others go on without the removed one',
  );
  await close('one', 'three');
  await workersEnd('three views removed');
  await forget();
}

async function checkRemovedWhileBooting(): Promise<void> {
  await evaluate(`(async () => {
    window.realms = []
    for (let step = 0; step < 25; step += 1) {
      const view = openCard('early' + step)
      const started = engines.length + 1
      while (step > 0 && engines.length < started) await new Promise((resolve) => setTimeout(resolve, 0))
      for (const deadline = performance.now() + step * 2; performance.now() < deadline;) await new Promise((resolve) => setTimeout(resolve, 0))
      if (step > 0) realms.push(new WeakRef(engines.at(-1).frame.contentWindow))
      view.remove()
    }
    for (const id of ['late']) {
      const view = openCard(id)
      await new Promise((resolve) => view.addEventListener('load', resolve, { once: true }))
      realms.push(new WeakRef(engines.at(-1).frame.contentWindow))
      view.remove()
    }
  })()`);
  await workersEnd('views removed while they boot');
  same(
    await evaluate(
      `[errors, document.querySelectorAll('iframe, ${lynxViewTag}').length]`,
    ),
    [[], 0],
    'a view removed while it boots reports nothing',
  );
  const engines = await evaluate<{ made: number; freed: number }>(
    `({ made: engines.filter(({ pointer }) => pointer !== undefined).length, freed: engines.filter(({ freed }) => freed === 1).length })`,
  );
  console.log(`views removed while they boot: ${JSON.stringify(engines)}`);
  check(
    engines.made > 0 && engines.made === engines.freed,
    'the engine of each that had one is freed once',
  );
  await forget();
  let left = -1;
  for (let turn = 0; turn < 20 && left !== 0; turn += 1) {
    await session.send('HeapProfiler.collectGarbage');
    await sleep(50);
    left = await evaluate<number>(
      `realms.filter((realm) => realm.deref() !== undefined).length`,
    );
  }
  same(
    [await evaluate(`realms.length`), left],
    [25, 0],
    'the realms of removed views are collected',
  );
  await open('after');
  same(await evaluate(`errors`), [], 'a view created after them is drawn');
}

async function checkEnd(): Promise<void> {
  await inEngine(
    `void (() => {
      const count = parent.counts = { interval: 0, frame: 0 }
      setInterval(() => { count.interval += 1 }, 1)
      const frame = () => { count.frame += 1; requestAnimationFrame(frame) }
      frame()
    })()`,
    'after',
  );
  await waitFor(
    `counts.interval > 3 && counts.frame > 3`,
    'the timers of the card run',
  );
  await evaluate(
    `(document.getElementById('after').remove(), void (window.stopped = { ...counts }))`,
  );
  await sleep(200);
  same(
    await evaluate(
      `[counts, engines.at(-1).sent.at(-1).type, engines.at(-1).received.at(-1).type]`,
    ),
    [await evaluate(`stopped`), 'dispose', 'disposed'],
    'the timers of a removed view stop, and its disposal is answered',
  );
  await workersEnd('a removed view');
  await forget();
}

async function checkErrors(): Promise<void> {
  const broken: [string, string][] = [
    [
      'a message the engine cannot read',
      `engineOf('broken').deliverToEngine({ type: 'resize' })`,
    ],
    [
      'an error the engine throws',
      `(({ exports }) => { const { engine_resize } = exports; exports.engine_resize = (_, ...rest) => engine_resize(0, ...rest) })(engineOf('broken')), engineOf('broken').deliverToEngine({ type: 'resize', viewport: { width: 10, height: 10, snapRatio: 1, autoHeight: false } })`,
    ],
  ];
  for (const [what, cause] of broken) {
    await open('broken', 'whole');
    await evaluate(`(${cause}, void 0)`);
    await waitFor(`errors.length > 0`, `${what}: an error`);
    await sleep(100);
    const errors = await evaluate<[string, string][]>(`errors`);
    console.log(`${what}: ${JSON.stringify(errors)}`);
    same(
      errors.map(([id]) => id),
      ['broken'],
      `${what} is reported once, by its own view`,
    );
    await inEngine(
      `(__AddInlineStyle(__GetPageElement(), 'background-color', 'rgb(1, 2, 3)'), __FlushElementTree(), void 0)`,
      'whole',
    );
    await waitFor(
      `getComputedStyle(document.getElementById('whole').shadowRoot.querySelector('[l-root]')).backgroundColor === 'rgb(1, 2, 3)'`,
      `${what}: the other view goes on`,
    );
    await open('next');
    same(await evaluate(`[instances.length, engineOf('next').instance]`), [
      1,
      0,
    ], `${what} does not retire the instance`);
    await close('broken', 'whole', 'next');
    await workersEnd(what);
    await forget();
  }
}

/** Waits until the engine that was the first of this case is freed, then looks whether that happens again. */
async function freedOnce(what: string): Promise<void> {
  await waitFor(`engines[0].freed > 0`, `${what}: its engine is freed`);
  await sleep(100);
  same(
    await evaluate(`engines[0].freed`),
    1,
    `${what}: its engine is freed once`,
  );
}

async function checkFreed(): Promise<void> {
  await open('freed');
  await evaluate(
    `(loads.length = 0, document.getElementById('freed').url = '/card.web.bundle?again', void 0)`,
  );
  await waitFor(`loads.length === 1`, 'the view is drawn with its second card');
  await freedOnce('a view that gets another card');
  same(
    await evaluate(`[engines.length, engines[1].freed]`),
    [2, 0],
    'and the engine of the second card is not',
  );
  await close('freed');
  await waitFor(
    `engines[1].freed === 1`,
    'the engine of the second card is freed',
  );
  await workersEnd('a view with two cards');
  await forget();

  await evaluate(`void openCard('failed', '/broken.web.bundle')`);
  await waitFor(
    `errors.length === 1`,
    'a view whose bundle has a broken section fails',
  );
  check(
    await evaluate<boolean>(`engines[0].pointer !== undefined`),
    'it had an engine',
  );
  await close('failed');
  await freedOnce('a view that failed to start');
  await workersEnd('a view that failed to start');
  await forget();

  await open('removed');
  await evaluate(
    `(document.getElementById('removed').remove(), window.frameLeft = engines[0].frame.isConnected || engines[0].freed)`,
  );
  same(
    await evaluate(`frameLeft`),
    0,
    'a removed view has lost its frame before its engine is freed',
  );
  await freedOnce('a view removed while it runs');
  same(await evaluate(`errors`), [], 'and reports nothing');
  await workersEnd('a view removed while it runs');
  await forget();
}

async function checkMemory(): Promise<void> {
  const sizes: number[] = [];
  for (let turn = 0; turn < 20; turn += 1) {
    await open('turn');
    await close('turn');
    await waitFor(`engines[0].freed === 1`, 'the engine is freed');
    sizes.push(
      await evaluate<number>(
        `instances[engines[0].instance].memory.buffer.byteLength`,
      ),
    );
    await workersEnd('a view of the cycle');
    await forget();
  }
  console.log(
    `the instance's memory after each of 20 views: ${
      sizes.map((size) => String(size / 65536)).join()
    } pages`,
  );
  check(
    sizes[19]! <= sizes[2]!,
    `it is no larger after the twentieth view than after the third: ${sizes.join()}`,
  );
}

/**
 * A call of the binding that traps while it holds its engine: `loadBundle` with
 * a string past the end of the memory, which only a check can write, since the
 * glue copies what it is given into the memory first.
 */
const TRAP =
  `(({ pointer, instance }) => instances[instance].engine_loadBundle(pointer, 0xfffffff0, 8, 0xfffffff0, 8))`;

async function checkRetirement(): Promise<void> {
  const traps: [string, string, boolean][] = [
    [
      'a trap in a message',
      `(engine) => { engine.exports.engine_resize = () => ${TRAP}(engine); engine.deliverToEngine({ type: 'resize', viewport: { width: 10, height: 10, snapRatio: 1, autoHeight: false } }) }`,
      true,
    ],
    [
      'a trap the card catches',
      `(engine) => { engine.exports.engine_flush = () => ${TRAP}(engine); engine.frame.contentWindow.eval('try { __FlushElementTree() } catch (error) { parent.caught = [error.name, error instanceof Error] }') }`,
      false,
    ],
  ];
  for (const [what, cause, reported] of traps) {
    await open('broken', 'whole');
    await inEngine(
      `(__AddEventListener(__GetPageElement(), 'tap', () => { __AddInlineStyle(__GetPageElement(), 'background-color', 'rgb(4, 5, 6)'); __FlushElementTree() }, {}), __FlushElementTree(), void 0)`,
      'whole',
    );
    const before = await evaluate<number>(`engineOf('whole').instance`);
    await evaluate(`((${cause})(engineOf('broken')), void 0)`);
    if (reported) {
      await waitFor(`errors.length > 0`, `${what}: an error`);
      const errors = await evaluate<[string, string][]>(`errors`);
      console.log(`${what}: ${JSON.stringify(errors)}`);
      check(
        errors.length === 1 && errors[0]?.[0] === 'broken'
          && errors[0][1].startsWith('RuntimeError'),
        `${what} is reported once, by its own view`,
      );
    } else {
      same(
        await evaluate(`caught`),
        ['RuntimeError', true],
        `${what}: is an error of the card's realm`,
      );
    }
    await evaluate(
      `document.getElementById('whole').shadowRoot.querySelector('[l-root]').click()`,
    );
    await waitFor(
      `getComputedStyle(document.getElementById('whole').shadowRoot.querySelector('[l-root]')).backgroundColor === 'rgb(4, 5, 6)'`,
      `${what}: a running view of the instance answers an event`,
    );
    await open('next', 'other');
    same(
      await evaluate(
        `[instances.length - 1, engineOf('whole').instance, engineOf('next').instance, engineOf('other').instance]`,
      ),
      [before + 1, before, before + 1, before + 1],
      `${what}: the next views share a new instance`,
    );
    same(
      await evaluate(
        `document.getElementById('next').shadowRoot.querySelectorAll('[l-run], [l-loose]').length > 0`,
      ),
      true,
      'and are drawn',
    );
    same(
      await evaluate(`fontFiles.at(-1)`),
      1,
      `${what}: the font is in the new instance, once`,
    );
    await close('broken', 'whole', 'next', 'other');
    await waitFor(
      `engines.every(({ freed }) => freed === 1)`,
      `${what}: every engine is given back`,
    );
    await workersEnd(what);
    await forget();
  }
}

/** Presses the page of a card whose listener sets a colour, and says what each frame painted of it. */
async function press(
  flush: boolean,
): Promise<{ colours: string[]; sameTask: boolean }> {
  await inEngine(
    `void (() => {
      const page = __GetPageElement()
      __AddInlineStyle(page, 'background-color', 'rgb(0, 0, 0)')
      let turn = 0
      __AddEventListener(page, 'tap', () => {
        turn += 1
        __AddInlineStyle(page, 'background-color', 'rgb(' + turn + ', 0, 0)')
        ${flush ? '__FlushElementTree()' : ''}
      }, {})
      __FlushElementTree()
    })()`,
    'press',
  );
  await evaluate(`(() => {
    const root = document.getElementById('press').shadowRoot.querySelector('[l-root]')
    const colour = () => getComputedStyle(root).backgroundColor
    window.presses = { colours: [], sameTask: [] }
    window.pressing?.abort()
    window.pressing = new AbortController()
    let pressed = 0
    window.addEventListener('click', () => {
      pressed += 1
      const expected = 'rgb(' + pressed + ', 0, 0)'
      const { port1, port2 } = new MessageChannel()
      let inTask = true
      port1.onmessage = () => { inTask = false }
      port2.postMessage(0)
      const observer = new MutationObserver(() => {
        if (colour() !== expected) return
        presses.sameTask.push(inTask)
        observer.disconnect()
      })
      observer.observe(root, { attributes: true })
      const probe = document.createElement('div')
      document.body.append(probe)
      // A resize observer is called once a frame's scripts have run, before it
      // is painted.
      const painted = new ResizeObserver(() => { presses.colours.push(colour() === expected); painted.disconnect(); probe.remove() })
      painted.observe(probe)
    }, { capture: true, signal: pressing.signal })
  })()`);
  for (let turn = 0; turn < 20; turn += 1) {
    for (const type of ['mousePressed', 'mouseReleased']) {
      await session.send('Input.dispatchMouseEvent', {
        type,
        x: 290,
        y: 5,
        button: 'left',
        clickCount: 1,
      });
    }
    await waitFor(
      `presses.colours.length === ${
        String(turn + 1)
      } && presses.sameTask.length === ${String(turn + 1)}`,
      'the press is drawn',
    );
    await sleep(turn);
  }
  return evaluate(
    `({ colours: presses.colours.map(String), sameTask: presses.sameTask.every(Boolean) })`,
  );
}

async function checkSameTask(): Promise<void> {
  for (const flush of [true, false]) {
    await open('press');
    const { colours, sameTask } = await press(flush);
    const what = flush
      ? 'a listener that flushes'
      : 'a listener that does not flush';
    console.log(
      `${what}: ${
        String(colours.filter((drawn) => drawn === 'true').length)
      } of ${
        String(colours.length)
      } in the next frame, in the task of the event: ${String(sameTask)}`,
    );
    check(
      colours.every((drawn) => drawn === 'true'),
      `${what}: its change is in the next frame: ${colours.join()}`,
    );
    if (flush) {
      check(
        sameTask,
        `${what}: its change is applied in the task of the event`,
      );
    }
    await close('press');
    await forget();
  }
}

async function checkFocus(): Promise<void> {
  await open('focus');
  await inEngine(
    `void (() => {
      const page = __GetPageElement()
      const field = globalThis.field = __CreateElement('input', 0)
      __SetID(field, 'field')
      __AddInlineStyle(field, 'width', '100px')
      __AddInlineStyle(field, 'height', '30px')
      __AppendElement(page, field)
      __FlushElementTree()
    })()`,
    'focus',
  );
  const control =
    `document.getElementById('focus').shadowRoot.querySelector('#field input')`;
  if (await waitFor(`${control} !== null`, 'the field is drawn')) {
    await evaluate(`${control}.focus()`);
    await sleep(50);
    await evaluate(`(async () => {
      const { UiOpApplier } = await import('/dist/applier.js')
      const { apply } = UiOpApplier.prototype
      window.order = []
      UiOpApplier.prototype.apply = function (buffer) {
        order.push('apply')
        document.addEventListener('blur', () => order.push('blur'), { capture: true, once: true })
        apply.call(this, buffer)
        order.push('applied')
      }
      window.engineSent = (engine, message) => { if (message.type === 'field') order.push('field ' + message.report.type) }
    })()`);
    await inEngine(
      `void (__RemoveElement(__GetPageElement(), field), __FlushElementTree())`,
      'focus',
    );
    await sleep(100);
    const order = await evaluate<string[]>(`order`);
    console.log(`a flush that removes the focused field: ${order.join(', ')}`);
    check(
      order.indexOf('field blur') > order.indexOf('applied')
        && order[0] === 'apply' && order[1] !== 'field blur',
      `the blur a flush causes reaches the engine after the flush: ${
        order.join(', ')
      }`,
    );
  }
  await evaluate(`void (window.engineSent = undefined)`);
  same(await evaluate(`errors`), [], 'no error of a focus');
  await close('focus');
  await forget();
}

async function checkBothPost(): Promise<void> {
  await open('fields');
  await inEngine(
    `void (() => {
      for (const id of ['composed', 'edited']) {
        const field = globalThis[id] = __CreateElement('input', 0)
        __SetID(field, id)
        __AddInlineStyle(field, 'width', '100px')
        __AddInlineStyle(field, 'height', '30px')
        __AppendElement(__GetPageElement(), field)
      }
      __SetAttribute(edited, 'input-filter', '[a-z]')
      __FlushElementTree()
    })()`,
    'fields',
  );
  const control = (id: string): string =>
    `document.getElementById('fields').shadowRoot.querySelector('#${id} input')`;
  const values = async (id: string): Promise<unknown[]> => {
    await sleep(100);
    return [
      await evaluate(`${control(id)}.value`),
      await inEngine(
        `new Promise((done) => __InvokeUIMethod(${id}, 'getValue', {}, ({ data }) => done(data.value)))`,
        'fields',
      ),
    ];
  };
  await waitFor(`${control('edited')} !== null`, 'the fields are drawn');
  await evaluate(`${control('composed')}.focus()`);
  await session.send('Input.imeSetComposition', {
    text: 'ab',
    selectionStart: 2,
    selectionEnd: 2,
  });
  await sleep(50);
  await inEngine(
    `void (__InvokeUIMethod(composed, 'blur', {}, () => {}), __FlushElementTree(), __InvokeUIMethod(composed, 'setValue', { value: 'script' }, () => {}), __FlushElementTree())`,
    'fields',
  );
  same(
    await values('composed'),
    ['script', 'script'],
    'a script writes the value of a field whose composition its last flush ended',
  );
  await evaluate(
    `(${
      control('edited')
    }.focus(), document.execCommand('insertText', false, 'a'), document.execCommand('delete'), document.execCommand('insertText', false, '1'))`,
  );
  same(
    await values('edited'),
    ['1', '1'],
    'three edits in one script, the first refused',
  );
  await close('fields');
  await forget();
}

/** Without a flush for this long, a card's start has finished flushing. */
const QUIET_MS = 300;

/** Counts the flushes of a view in the page's `flushes.flush`, and returns when there has been none for `QUIET_MS`, or after 5 s. */
async function countFlushes(view: string): Promise<void> {
  await evaluate(`(() => {
    const { exports } = engineOf(${JSON.stringify(view)})
    const { engine_flush } = exports
    window.flushes = { flush: 0, tick: 0 }
    exports.engine_flush = (...given) => { flushes.flush += 1; return engine_flush(...given) }
  })()`);
  const deadline = Date.now() + 5000;
  let last = 0;
  for (
    let since = Date.now();
    Date.now() - since < QUIET_MS && Date.now() < deadline;
  ) {
    await sleep(20);
    const now = await evaluate<number>(`flushes.flush`);
    if (now !== last) since = Date.now();
    last = now;
  }
}

async function checkPictures(): Promise<void> {
  await open('pictures');
  // The card's start still flushes two or three times right after `load`, by
  // `__FlushElementTree` and by the scheduled `commit` of the engine's realm
  // (`host.ts`). Those pass before the flushes of the answers are counted.
  await countFlushes('pictures');
  const answered = await evaluate<number[]>(`(async () => {
    const engine = engineOf('pictures')
    const { engine_tick } = engine.exports
    window.pictures = []
    engine.frame.contentWindow.eval(${
    JSON.stringify(`(() => {
      for (let turn = 0; turn < 6; turn += 1) {
        const picture = __CreateElement('image', 0)
        __SetID(picture, 'p' + turn)
        __SetAttribute(picture, 'auto-size', '')
        __AddInlineStyle(picture, 'flex-shrink', '0')
        __SetAttribute(picture, 'src', parent.pictureOf(turn))
        __AddEventListener(picture, 'load', () => {
          const { width } = parent.document.getElementById('pictures').shadowRoot.querySelector('#p' + turn).getBoundingClientRect()
          parent.pictures.push([turn, width, { ...parent.flushes }])
        }, {})
        __AppendElement(__GetPageElement(), picture)
      }
      __FlushElementTree()
    })()`)
  })
    engine.exports.engine_tick = (...given) => { flushes.tick += 1; return engine_tick(...given) }
    flushes.flush = 0
    for (const turn of [5, 4, 3, 2, 1, 0]) {
      const source = pictureOf(turn)
      engine.deliverToEngine({ type: 'pictureEvent', kind: 'loaded', source, width: 10 + turn, height: 10 })
      engine.deliverToEngine({ type: 'pictureEvent', kind: 'ready', source })
    }
    await Promise.resolve()
    return [flushes.flush, flushes.tick]
  })()`);
  same(
    answered,
    [0, 0],
    'twelve answers about pictures flush nothing in their task',
  );
  await waitFor(`pictures.length >= 6`, 'the load events');
  same(
    await evaluate(`pictures.slice(0, 6)`),
    [5, 4, 3, 2, 1, 0].map((turn) => [turn, 10 + turn, { flush: 0, tick: 1 }]),
    'one flush lays out every picture before the load events, which come in the order of the answers',
  );
  await close('pictures');
  await forget();
}

async function checkModules(): Promise<void> {
  await open('modules');
  same(
    await inEngine(`lynx.module('Info') === undefined`, 'modules'),
    true,
    'no module without a map',
  );
  await evaluate(`(document.getElementById('modules').mainThreadModules = {
    Info: { invoke(method, ...given) { if (method === 'fail') throw new Error('refused'); return [method, given, this === document.getElementById('modules').mainThreadModules.Info] } },
  }, void 0)`);
  same(
    await inEngine(`lynx.module('Info').invoke('sum', 1, { a: 2 })`, 'modules'),
    ['sum', [1, { a: 2 }], true],
    'a module of the map is called in the call',
  );
  same(
    await inEngine(
      `[lynx.module('Other') === undefined, (() => { try { lynx.module('Info').invoke('fail') } catch (error) { return error.message } })()]`,
      'modules',
    ),
    [true, 'refused'],
    'a name not in it, and a method that throws',
  );
  await evaluate(
    `(document.getElementById('modules').mainThreadModules = { Other: { invoke: () => 'other' } }, void 0)`,
  );
  same(
    await inEngine(
      `[lynx.module('Info') === undefined, lynx.module('Other').invoke()]`,
      'modules',
    ),
    [true, 'other'],
    'each look-up reads the current map',
  );
  await close('modules');
  await forget();
}

/** What the main-thread script reports and throws, as `error` events. */
async function checkScriptErrors(): Promise<void> {
  await open('script');
  await evaluate(`(() => {
    window.details = []
    document.getElementById('script').addEventListener('error', ({ detail }) => details.push(detail))
  })()`);
  await inEngine(
    `void (() => {
      parent.given = ['reported', 'released', 'timer', 'promise', 'unset'].map((text) => new Error(text))
      _ReportError(parent.given[0])
      _SetSourceMapRelease({ release: '1' })
      _ReportError(parent.given[1])
      setTimeout(() => {
        void Promise.reject(parent.given[3])
        setTimeout(() => { _SetSourceMapRelease({}); _ReportError(parent.given[4]) }, 50)
        throw parent.given[2]
      })
    })()`,
    'script',
  );
  await waitFor(`details.length === 5`, 'the errors of a script');
  same(
    await evaluate(
      `details.map(({ error, release, fileName, sourceMap }) => [error.message, given.includes(error), error.stack !== '' && typeof error.stack, String(release), fileName, sourceMap])`,
    ),
    [
      ['reported', ''],
      ['released', '1'],
      ['timer', '1'],
      ['promise', '1'],
      ['unset', 'undefined'],
    ].map(([message, release]) => [
      message,
      true,
      'string',
      release,
      'lepus.js',
      { offset: { line: 2, col: 0 } },
    ]),
    'each event has the error object itself and the release set before it',
  );
  await close('script');
  await forget();
}

async function checkPolicy(): Promise<void> {
  await evaluate(
    `(() => { const frame = document.createElement('iframe'); frame.id = 'policy'; frame.style.cssText = 'width: 400px; height: 400px'; frame.src = '/policy'; document.body.append(frame) })()`,
  );
  const inside = `document.getElementById('policy').contentWindow`;
  if (!(await waitFor(`${inside}.ready === true`, 'the page with a policy'))) {
    return;
  }
  same(
    await evaluate(
      `(() => { try { return ${inside}.eval('1') } catch (error) { return error.name } })()`,
    ),
    'EvalError',
    'the policy refuses eval',
  );
  await evaluate(`void ${inside}.openCard('view')`);
  await waitFor(
    `${inside}.loads.length === 1 || ${inside}.errors.length > 0`,
    'the card under a policy',
  );
  same(
    await evaluate(
      `[${inside}.loads, ${inside}.errors, ${inside}.document.getElementById('view').shadowRoot.querySelectorAll('[l-run], [l-loose]').length > 0]`,
    ),
    [['view'], [], true],
    'a card is drawn where scripts need a nonce',
  );
  const reported = async (page: string): Promise<unknown> => {
    await evaluate(
      `${page}.openCard('bad', '/bad.web.bundle').addEventListener('error', ({ detail }) => { ${page}.file = detail.fileName })`,
    );
    await waitFor(
      `${page}.errors.length > 0`,
      'the error of a card that does not parse',
    );
    // Chrome names the call that inserted the script in the message.
    return evaluate(
      `${page}.errors.map(([id, message]) => [id, message.replace("Failed to execute 'append' on 'Element': ", ''), ${page}.file])`,
    );
  };
  const [free, bound] = [await reported('window'), await reported(inside)];
  console.log(`a script that does not parse: ${JSON.stringify(free)}`);
  same(bound, free, 'a syntax error is reported the same under the policy');
  await checkNames('window', 'without a policy');
  await checkNames(inside, 'under a policy');
  await evaluate(`document.getElementById('policy').remove()`);
  await close('bad');
  await forget();
}

/** What the code of the `names` card reads, in the page `page`. */
async function checkNames(page: string, what: string): Promise<void> {
  await evaluate(`void (() => {
    const view = ${page}.openCard('names', '/names.web.bundle')
    view.globalProps = { first: 1 }
  })()`);
  await waitFor(
    `${page}.loads.includes('names') || ${page}.errors.some(([id]) => id === 'names')`,
    `${what}: the card that reads its names`,
  );
  const view = `${page}.document.getElementById('names')`;
  const frame = `${view}.shadowRoot.querySelector('iframe').contentWindow`;
  same(
    await evaluate(`${frame}.atStart`),
    {
      absent: [],
      same: true,
      modules: 'undefined',
      undefinedNames: ['undefined', 'undefined', 'undefined'],
      navigator: 'TypeError',
      postMessage: 'TypeError',
      window: 'nothing',
      receiver: 'undefined',
    },
    `${what}: the names at the first line of a card`,
  );
  same(
    await evaluate(`${frame}.created`),
    1,
    `${what}: a bare call uses the function the card replaced`,
  );
  same(
    await evaluate(
      `(async () => { await ${view}.updateGlobalProps({ second: 2 }); return ${frame}.props() })()`,
    ),
    { first: 1, second: 2 },
    `${what}: code that has already run reads the new global props`,
  );
  await evaluate(`${view}.updateGlobalProps({ third: 3 })`);
  await waitFor(
    `${frame}.backgroundProps?.third === 3`,
    `${what}: the background script hears of the new global props`,
  );
  same(
    await evaluate(`[${frame}.props(), ${frame}.backgroundProps]`),
    [{ first: 1, second: 2, third: 3 }, { first: 1, second: 2, third: 3 }],
    `${what}: both threads have the same global props`,
  );
  await evaluate(`${view}.remove()`);
}

async function checkMarkupPage(): Promise<void> {
  await evaluate(`void openCard('markup', '/page.web.bundle')`);
  await waitFor(
    `loads.includes('markup') || errors.some(([id]) => id === 'markup')`,
    'the card with a <page>',
  );
  same(
    await evaluate(`(() => {
      const root = document.getElementById('markup').shadowRoot
      const drawn = root.querySelector('#drawn')?.getBoundingClientRect()
      return [drawn?.width, drawn?.height, root.querySelector('iframe')?.contentWindow.ran]
    })()`),
    [30, 20, 1],
    'a <page> is drawn and the main-thread script beside it has run',
  );
  await close('markup');
}

async function checkInspector(): Promise<void> {
  await open('inspected');
  await inEngine(
    `void (() => {
      const page = __GetPageElement()
      const box = __CreateView(0)
      __SetID(box, 'box')
      __SetClasses(box, 'box')
      __SetInlineStyles(box, 'position: absolute; width: 40px; height: 30px')
      const field = __CreateElement('x-input', 0)
      __AppendElement(page, box)
      __AppendElement(page, field)
      __FlushElementTree()
    })()`,
    'inspected',
  );
  await waitFor(
    `document.getElementById('inspected').shadowRoot.querySelector('#box') !== null`,
    'the inspected box is drawn',
  );
  await evaluate(`void (() => {
    const { engine, calls } = engineOf('inspected')
    window.inspected = { engine, calls }
    inspected.drawn = () => {
      const element = document.getElementById('inspected').shadowRoot.querySelector('#box')
      return [element.getBoundingClientRect().width, getComputedStyle(element).opacity].join(' ')
    }
    const page = engine.createPage()
    const [box, field] = Array.from(engine.childNodeIds(page)).slice(-2)
    Object.assign(inspected, { page, box, field })
  })()`);
  same(
    await evaluate(`(() => {
      const { engine, page, box, field } = inspected
      const root = engine.shadowRoot(field)
      const texts = []
      const walk = (node) => { if (engine.nodeType(node) === 3) texts.push(typeof engine.nodeText(node)); engine.childNodeIds(node).forEach(walk) }
      walk(root)
      return [
        engine.nodeOf(engine.wireId(box)) === box,
        engine.nodeOf(4294967294) === undefined,
        [engine.parentNode(page), page, root].map((node) => engine.nodeType(node)),
        engine.shadowHost(root) === field,
        engine.shadowRoot(box) === undefined,
        engine.nodeText(box) === undefined,
        texts.length > 0 && texts.every((type) => type === 'string'),
      ]
    })()`),
    [true, true, [9, 1, 11], true, true, true, true],
    'an inspector finds the nodes of the card, those of a shadow tree included',
  );
  same(
    await evaluate(`(() => {
      const { engine, box } = inspected
      const model = engine.boxModel(box)
      const thrown = (run) => { try { run(); return 'nothing' } catch (error) { return error.message } }
      const gone = engine.createElement('view')
      engine.dropElement(gone)
      return [model.length, ...model.slice(-2), thrown(() => engine.nodeType(gone)), thrown(() => engine.removeInspectorSheet(7))]
    })()`),
    [
      34,
      40,
      30,
      'Engine.nodeType received a stale node id',
      'no inspector sheet has the number 7',
    ],
    'the box model is 34 numbers, and what names nothing throws',
  );

  const sheet = await evaluate<number>(
    `inspected.sheet = inspected.calls.createInspectorSheet('.other {} .box { opacity: 0.5; width: 60px !important }')`,
  );
  await waitFor(
    `inspected.drawn() === '60 0.5'`,
    'a sheet of the inspector is drawn',
  );
  const { inline, rules } = readMatchedStyles(
    await evaluate<string[]>(`inspected.engine.matchedStyles(inspected.box)`),
  );
  same(
    inline.map(({ name, value }) => `${name}: ${value}`),
    ['position: absolute', 'width: 40px', 'height: 30px'],
    'the matched styles have the inline declarations',
  );
  same(rules.at(-1), {
    origin: 'author',
    sheet: { number: sheet, index: 1 },
    selectors: [{ text: '.box', matches: true }],
    declarations: [
      { name: 'opacity', value: '0.5', important: false },
      { name: 'width', value: '60px', important: true },
    ],
  }, 'and the rule of the sheet last, by its number and index');
  check(
    rules[0]?.origin === 'user-agent' && rules[0].sheet === undefined,
    'and a rule of the engine without a sheet first',
  );

  await evaluate(
    `inspected.calls.replaceInspectorSheet(inspected.sheet, '.box { opacity: 0.25 }')`,
  );
  await waitFor(`inspected.drawn() === '40 0.25'`, 'its other text is drawn');
  await evaluate(
    `inspected.calls.setInlineStyleText(inspected.box, 'position: absolute;  width: 50px !important')`,
  );
  await waitFor(`inspected.drawn() === '50 0.25'`, 'an inline style is drawn');
  same(
    await evaluate(`inspected.engine.getAttribute(inspected.box, 'style')`),
    'position: absolute;  width: 50px !important',
    'and read as it was written',
  );
  await evaluate(`inspected.calls.removeInspectorSheet(inspected.sheet)`);
  await waitFor(`inspected.drawn() === '50 1'`, 'a removed sheet is gone');
  same(await evaluate(`errors`), [], 'no error of the inspected view');
  await close('inspected');
}

/** Types what the filter refuses and counts the edits a frame painted. */
async function measureRefused(): Promise<void> {
  await open('refused');
  await inEngine(
    `void (() => {
      const field = __CreateElement('input', 0)
      __SetID(field, 'field')
      __SetAttribute(field, 'input-filter', '[a-z]')
      __AddInlineStyle(field, 'width', '100px')
      __AddInlineStyle(field, 'height', '30px')
      __AppendElement(__GetPageElement(), field)
      __FlushElementTree()
    })()`,
    'refused',
  );
  const control =
    `document.getElementById('refused').shadowRoot.querySelector('#field input')`;
  await waitFor(`${control} !== null`, 'the field is drawn');
  await evaluate(`(() => {
    const control = ${control}
    control.focus()
    const probe = document.createElement('div')
    document.body.append(probe)
    window.painted = 0
    new ResizeObserver(() => { if (control.value !== '') painted += 1 }).observe(probe)
    let wide = false
    const frame = () => { wide = !wide; probe.style.width = wide ? '10px' : '20px'; requestAnimationFrame(frame) }
    frame()
  })()`);
  await evaluate(
    `void (window.edits = 0, window.engineSent = (engine, message) => { if (message.type === 'field' && message.report.type === 'edit') edits += 1 })`,
  );
  const kinds: [string, () => Promise<void>][] = [
    ['a key', async () => {
      await session.send('Input.dispatchKeyEvent', {
        type: 'keyDown',
        key: 'a',
        code: 'KeyA',
        windowsVirtualKeyCode: 65,
        text: 'a',
      });
      await session.send('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: 'a',
        code: 'KeyA',
        windowsVirtualKeyCode: 65,
      });
    }],
    ['five characters at once', async () => {
      await session.send('Input.insertText', { text: 'abcde' });
    }],
    ['the end of a composition', async () => {
      await session.send('Input.imeSetComposition', {
        text: 'ab',
        selectionStart: 2,
        selectionEnd: 2,
      });
      await sleep(40);
      await evaluate(
        `${control}.addEventListener('compositionend', () => { painted = 0 }, { capture: true, once: true })`,
      );
      await session.send('Input.insertText', { text: 'ab' });
    }],
  ];
  for (const [kind, edit] of kinds) {
    let shown = 0;
    let most = 0;
    let kept = 0;
    for (let turn = 0; turn < 60; turn += 1) {
      await evaluate(`void (painted = 0)`);
      await edit();
      await sleep(80 + Math.random() * 17);
      const frames = await evaluate<number>(`painted`);
      if (frames > 0) shown += 1;
      most = Math.max(most, frames);
      if ((await evaluate<string>(`${control}.value`)) !== '') kept += 1;
    }
    check(
      (await evaluate<number>(`edits`)) >= 60,
      `${kind}: each edit is reported`,
    );
    await evaluate(`void (edits = 0)`);
    console.log(
      `refused, ${kind}: shown ${String(shown)} of 60, at most ${
        String(most)
      } frames, kept ${String(kept)}`,
    );
  }
  await evaluate(`void (painted = 0)`);
  await session.send('Input.insertText', { text: '1' });
  await sleep(100);
  check(
    (await evaluate<number>(`painted`)) > 0,
    'a character the filter takes is seen in the frames',
  );
  await close('refused');
}

await runCheckPage({
  name: 'engine realm check',
  needs: [
    'client/index.js',
    'engine-worker/index.js',
    'background/index.js',
    'engine/web_core_wasm.js',
    'engine/web_core_wasm_bg.wasm',
  ],
  html: html(pageScript(ENGINE_TAP)),
  metrics: { width: 800, height: 800 },
  serve(url) {
    if (url.pathname === '/policy') {
      return {
        text: html(pageScript(''), `nonce="${NONCE}"`),
        type: 'text/html; charset=utf-8',
        policy: POLICY,
      };
    }
    if (url.pathname === '/card.web.bundle') return { file: bundle };
    if (url.pathname === '/bad.web.bundle') {
      return { text: bad, type: 'application/octet-stream' };
    }
    if (url.pathname === '/page.web.bundle') {
      return { text: markupPage, type: 'application/octet-stream' };
    }
    if (url.pathname === '/names.web.bundle') {
      return { text: names, type: 'application/octet-stream' };
    }
    if (url.pathname === '/broken.web.bundle') {
      return { text: broken, type: 'application/octet-stream' };
    }
    if (url.pathname === '/roboto.ttf') return { file: roboto };
    return undefined;
  },
  async prepare() {
    session.listen(watch);
    await session.send('Target.setAutoAttach', {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: true,
    });
  },
  async run() {
    await workersEnd('the sample');
    await checkTogether();
    await checkRemovedWhileBooting();
    await checkEnd();
    await checkErrors();
    await checkFreed();
    await checkMemory();
    await checkRetirement();
    await checkSameTask();
    await checkFocus();
    await checkBothPost();
    await checkPictures();
    await checkModules();
    await checkScriptErrors();
    await checkPolicy();
    await checkMarkupPage();
    await checkInspector();
    if (process.argv.includes('--measure')) await measureRefused();
  },
});
