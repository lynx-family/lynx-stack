// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Checks the CSS hot update of a shown card (`ts/runtime/entry-style.ts`) in
// headless Chrome, sent as `@lynx-js/css-extract-webpack-plugin` sends it: the
// card's main-thread script is the plugin's own runtime file followed by the
// code that makes the page, and its background script dispatches the plugin's
// `lynx.hmr.css` event. The plugin's background file is not used: it is written
// for webpack's module scope and loads the update over the network. The update
// bundles are made by web-core's encoder, as in web-core's own test.
//
// Run after `pnpm turbo build --filter @lynx-js/web-core-wasm`:
//   node scripts/hot-update-check.ts [--chrome <path>]

import { encode, encodeLynxXML } from '@lynx-js/web-core/encode';
import { readFileSync } from 'node:fs';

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
import { ENGINE_TAP } from './engine-tap.ts';

const LISTENER = readFileSync(
  new URL(
    '../../../webpack/css-extract-webpack-plugin/runtime/hotModuleReplacement.lepus.cjs',
    import.meta.url,
  ),
  'utf8',
);

type Keyframes = Record<string, [property: string, from: string, to: string]>;

/** The browser runs `fade` and `still`, the engine samples `grow`. */
const KEYFRAMES: Keyframes = {
  fade: ['opacity', '0', '0.5'],
  still: ['opacity', '0', '0.5'],
  grow: ['width', '0px', '1000px'],
};
const DURATION = 100_000;

const card = encodeLynxXML(
  `<lynx engine-version="4.2"><style>
.test { width: 100px; height: 40px; background-color: rgb(255, 0, 0); opacity: 0.5 }
${
    Object.entries(KEYFRAMES).map(([name, [property, from, to]]) =>
      `@keyframes ${name} { from { ${property}: ${from} } to { ${property}: ${to} } }`
    ).join('\n')
  }
</style><script thread="main">${LISTENER}
globalThis.renderPage = () => {
  const page = __CreatePage('0', 0)
  for (const [id, name] of [['test', 'test'], ['after', 'after']]) {
    const element = __CreateView(0)
    __SetID(element, id)
    __SetClasses(element, name)
    __AppendElement(page, element)
  }
  for (const [id, animation] of [['fade', 'fade ${DURATION}ms'], ['still', 'still ${DURATION}ms'], ['grow', 'grow ${DURATION}ms'], ['over', 'fade 1ms']]) {
    const element = __CreateView(0)
    __SetID(element, id)
    __SetInlineStyles(element, 'height: 5px; animation: ' + animation + ' linear')
    __AppendElement(page, element)
  }
  __SetInlineStyles(page, 'display: flex; flex-direction: column; align-items: flex-start')
  __FlushElementTree()
}
</script><script thread="background">
globalThis.hotUpdate = (data) => lynx.getCoreContext().dispatchEvent({ type: 'lynx.hmr.css', data })
</script></lynx>`,
);
if (!card.success) throw new Error(card.message);
const { buffer } = card;

interface Update {
  style?: Record<string, string>;
  keyframes?: Keyframes;
  appType?: string;
  manifest?: Record<string, string>;
}

const declarations = (
  style: Record<string, string>,
): { name: string; value: string }[] =>
  Object.entries(style).map(([name, value]) => ({ name, value }));

function updateBundle(
  { style, keyframes = {}, appType = 'card', manifest = {} }: Update,
): Uint8Array {
  return encode(
    {
      styleInfo: {
        '0': [
          ...(style === undefined ? [] : [{
            type: 'StyleRule',
            selectorText: { value: '.test' },
            style: declarations(style),
            variables: {},
          }]),
          ...Object.entries(keyframes).map(([name, [property, from, to]]) => ({
            type: 'KeyframesRule',
            name: { value: name },
            styles: Object.entries({ from, to }).map(([key, value]) => ({
              keyText: { value: key },
              style: declarations({ [property]: value }),
            })),
          })),
        ],
      },
      manifest,
      cardType: 'react',
      appType,
      pageConfig: {},
      lepusCode: {},
      customSections: {},
      elementTemplates: {},
    } as unknown as Parameters<typeof encode>[0],
  );
}

const base64 = (bytes: Uint8Array): string =>
  Buffer.from(bytes).toString('base64');
const box = (width: number, height: number, color: string): string =>
  base64(
    updateBundle({
      style: {
        width: `${String(width)}px`,
        height: `${String(height)}px`,
        'background-color': color,
      },
    }),
  );

/** `bundle` with the content of its `StyleInfo` section overwritten. */
function withBrokenStyleInfo(bundle: Uint8Array): Uint8Array {
  const broken = Uint8Array.from(bundle);
  const view = new DataView(broken.buffer);
  for (let at = 12; at < broken.length;) {
    const length = view.getUint32(at + 4, true);
    if (view.getUint32(at, true) === 2) {
      broken.fill(255, at + 8, at + 8 + length);
    }
    at += 8 + length;
  }
  return broken;
}

const html =
  `<!doctype html><meta charset="utf-8"><style>body { margin: 0 }</style><body><script type="module">
${ENGINE_TAP}
window.errors = []
document.addEventListener('error', (event) => { if (event.detail !== undefined) errors.push(String(event.detail.error?.message)) }, true)
window.fetches = 0
document.addEventListener('fetch', () => { fetches += 1 }, true)
window.logged = { warn: [], error: [] }
for (const level of ['warn', 'error']) console[level] = (...values) => { logged[level].push(values.map(String).join(' ')) }
window.decodes = 0
const { postMessage } = Worker.prototype
Worker.prototype.postMessage = function (message, ...rest) {
  if (message?.type === 'load') decodes += 1
  return postMessage.call(this, message, ...rest)
}
window.revoked = 0
const { revokeObjectURL } = URL
URL.revokeObjectURL = (url) => { revoked += 1; revokeObjectURL.call(URL, url) }
await import('/dist/client/index.js')
window.replacements = 0
window.openCard = () => new Promise((resolve) => {
  const view = document.createElement('${lynxViewTag}')
  view.id = 'view'
  view.style.cssText = 'display: flex; width: 300px; height: 300px'
  view.url = '/card.web.bundle'
  view.addEventListener('load', () => {
    const { exports } = engineOf('view')
    const { engine_replaceEntrySheet } = exports
    exports.engine_replaceEntrySheet = (...values) => { replacements += 1; return engine_replaceEntrySheet(...values) }
    resolve()
  }, { once: true })
  document.body.append(view)
})
window.drawn = () => {
  const [test, after] = ['test', 'after'].map((id) => document.getElementById('view').shadowRoot.querySelector('#' + id))
  const { width, height } = test.getBoundingClientRect()
  const { backgroundColor, opacity } = getComputedStyle(test)
  return [width, height, backgroundColor, opacity, after.getBoundingClientRect().top].join(' ')
}
window.element = (id) => document.getElementById('view').shadowRoot.querySelector('#' + id)
window.browserRun = (id) => element(id).getAnimations().map((animation) => ({
  startTime: Math.round(animation.startTime),
  playState: animation.playState,
  opacities: animation.effect.getKeyframes().map(({ opacity }) => opacity),
}))
window.progress = () => (document.timeline.currentTime - element('still').getAnimations()[0].startTime) / ${DURATION}
window.fadesTo = (end) => Math.abs(Number(getComputedStyle(element('fade')).opacity) - progress() * end) < 1e-3
window.growsTo = (end) => Math.abs(element('grow').getBoundingClientRect().width - progress() * end) < 10
window.counts = () => ({ decodes, replacements, fetches, warnings: logged.warn.length, errors: logged.error.length })
window.ready = true
</script>`;

const workers: string[] = [];
function watchWorkers(event: DevToolsEvent): void {
  if (event.method !== 'Target.attachedToTarget') return;
  const { type, url } = event.params['targetInfo'] as {
    type: string;
    url: string;
  };
  if (type === 'worker' && url.includes('/background/')) {
    workers.push(event.params['sessionId'] as string);
  }
}

/** The event of the plugin's background file, for each of `contents` in one task. */
function send(
  contents: string[],
  entry?: string,
  cssId = '0',
  deps: Record<string, string[]> = {},
): Promise<void> {
  const updates = contents.map((content) => ({ cssId, content, deps, entry }));
  return evaluate(
    `${JSON.stringify(updates)}.forEach((data) => hotUpdate(data))`,
    workers.at(-1),
  );
}

interface Counts {
  decodes: number;
  replacements: number;
  fetches: number;
  warnings: number;
  errors: number;
}
const counts = (): Promise<Counts> => evaluate<Counts>(`counts()`);
const drawn = (): Promise<string> => evaluate<string>(`drawn()`);
const shows = (expected: string, what: string): Promise<boolean> =>
  waitFor(`drawn() === ${JSON.stringify(expected)}`, `${what}: ${expected}`);

/** What `run` adds to the counts, once `settled` holds and 200 ms have passed. */
async function added(
  run: () => Promise<unknown>,
  settled: (before: Counts) => string,
): Promise<Partial<Counts>> {
  const before = await counts();
  await run();
  await waitFor(settled(before), 'an update to end');
  await new Promise((resolve) => setTimeout(resolve, 200));
  const after = await counts();
  return Object.fromEntries(
    Object.entries(after)
      .map(([name, value]) => [name, value - before[name as keyof Counts]])
      .filter(([, value]) => value !== 0),
  ) as Partial<Counts>;
}

/** The animations go on for `DURATION`, so every later instant shows them. */
async function keyframesFollow(): Promise<void> {
  await waitFor(
    `browserRun('still').length === 1 && progress() > 0.02 && growsTo(1000)`,
    'the animations to have run for two seconds',
  );
  const start = await evaluate<number>(`browserRun('fade')[0].startTime`);
  same(
    await evaluate(`['fade', 'still', 'over'].map(browserRun)`),
    [
      [{ startTime: start, playState: 'running', opacities: ['0', '0.5'] }],
      [{ startTime: start, playState: 'running', opacities: ['0', '0.5'] }],
      [],
    ],
    'the animations before the update',
  );
  check(await evaluate(`fadesTo(0.5)`), 'the first keyframes are drawn');
  await evaluate(`window.still = element('still').getAnimations()[0]`);

  const bundle = updateBundle({
    style: {
      width: '100px',
      height: '40px',
      'background-color': 'rgb(255, 0, 0)',
      opacity: '0.5',
    },
    keyframes: {
      ...KEYFRAMES,
      fade: ['opacity', '0', '1'],
      grow: ['width', '0px', '3000px'],
    },
  });
  await send([base64(bundle)]);
  await waitFor(
    `browserRun('fade')[0]?.opacities[1] === '1'`,
    'the browser runs the new keyframes',
  );
  same(
    await evaluate(`['fade', 'over'].map(browserRun)`),
    [
      [{ startTime: start, playState: 'running', opacities: ['0', '1'] }],
      [],
    ],
    'the animation the browser runs keeps its start time, and the one that is over does not start again',
  );
  check(await evaluate(`fadesTo(1)`), 'the new keyframes are drawn');
  check(
    await evaluate(
      `element('still').getAnimations()[0] === still && still.playState === 'running'`,
    ),
    'an animation with the same keyframes is not replaced',
  );
  await waitFor(
    `growsTo(3000)`,
    'the animation the engine samples goes on with the new keyframes',
  );
}

const requested: string[] = [];

async function run(): Promise<void> {
  await evaluate(`openCard()`);
  await waitFor(`document.getElementById('view') !== null`, 'the card');
  const deadline = Date.now() + 5000;
  while (
    workers.length === 0
    || !(await evaluate<boolean>(
      `typeof hotUpdate === 'function'`,
      workers.at(-1),
    ))
  ) {
    if (Date.now() > deadline) throw new Error('the background script is late');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  same(await drawn(), '100 40 rgb(255, 0, 0) 0.5 40', 'the card as it loads');
  await keyframesFollow();
  same(await drawn(), '100 40 rgb(255, 0, 0) 0.5 40', 'the rest stays');

  const blue = box(60, 20, 'rgb(0, 0, 255)');
  same(
    await added(
      () => send([blue], '__Card__', '1000', { '1000': ['1001', '1002'] }),
      ({ replacements }) => `replacements > ${String(replacements)}`,
    ),
    { decodes: 1, replacements: 1 },
    'the three calls of one event replace once and fetch nothing',
  );
  same(
    await drawn(),
    '60 20 rgb(0, 0, 255) 1 20',
    'an update changes the style, the box and what follows it, and a declaration that is gone stops applying',
  );
  same(
    await added(() => send([blue, blue], '__Card__', '1000'), () => `true`),
    {},
    'the same content again is not decoded',
  );

  const green = box(70, 25, 'rgb(0, 128, 0)');
  const yellow = box(80, 30, 'rgb(255, 255, 0)');
  same(
    await added(
      () => send([green, yellow]),
      ({ replacements }) => `replacements > ${String(replacements + 1)}`,
    ),
    { decodes: 2, replacements: 2 },
    'two updates of one task both apply, without an entry',
  );
  await shows('80 30 rgb(255, 255, 0) 1 30', 'the later of two updates stays');

  await send([green], '/card.web.bundle');
  await shows('70 25 rgb(0, 128, 0) 1 25', 'the card by its URL as given');
  await send(
    [yellow],
    await evaluate<string>(`new URL('/card.web.bundle', location.href).href`),
  );
  await shows('80 30 rgb(255, 255, 0) 1 30', 'the card by its absolute URL');

  same(
    await added(
      async () => {
        await send([blue, green], 'https://cards.example/lazy.web.bundle');
        await send([blue], 'https://cards.example/other.web.bundle');
      },
      ({ warnings }) => `logged.warn.length > ${String(warnings + 1)}`,
    ),
    { warnings: 2 },
    'an update that names a lazy bundle warns once per bundle and does nothing',
  );
  same(
    await evaluate(`logged.warn.at(-2)`),
    'web-core-wasm does not support the CSS hot update of a lazy bundle: https://cards.example/lazy.web.bundle',
    'the warning names the bundle',
  );

  const style = { width: '10px', height: '10px' };
  const revoked = await evaluate<number>(`revoked`);
  same(
    await added(
      () =>
        send([base64(updateBundle({
          style,
          appType: 'DynamicComponent',
          manifest: { '/app-service.js': 'globalThis.ran = 1' },
        }))]),
      () => `revoked > ${String(revoked)}`,
    ),
    { decodes: 1 },
    'the update of a lazy bundle sent for the card is left out',
  );
  check(
    (await evaluate<number>(`revoked`)) === revoked + 1,
    'the script URL of an update is revoked',
  );
  same(
    await added(() => send([yellow]), () => `true`),
    {},
    'the content that applies is still known after an update that does not',
  );

  const wrong: [string, string][] = [
    ['no base64', '***'],
    ['no bundle', base64(new TextEncoder().encode('neither of the two'))],
    [
      'a cut bundle',
      base64(updateBundle({ style }).subarray(0, -20)),
    ],
    [
      'a bundle whose StyleInfo is none',
      base64(withBrokenStyleInfo(updateBundle({ style }))),
    ],
  ];
  for (const [what, content] of wrong) {
    const change = await added(
      () => send([content], '__Card__', '1', { '1': ['2'] }),
      ({ errors }) => `logged.error.length > ${String(errors)}`,
    );
    check(
      change.errors === 1,
      `${what} is one error: ${JSON.stringify(change)}`,
    );
    const text = await evaluate<string>(`logged.error.at(-1)`);
    console.log(`${what}: ${text}`);
    check(
      text.startsWith('the CSS hot update failed: '),
      `${what} is reported: ${text}`,
    );
    same(
      await drawn(),
      '80 30 rgb(255, 255, 0) 1 30',
      `${what} changes nothing`,
    );
  }

  await send([blue]);
  await shows('60 20 rgb(0, 0, 255) 1 20', 'an update after the failed ones');
  await send([base64(updateBundle({}))]);
  await waitFor(
    `drawn().startsWith('0 0 rgba(0, 0, 0, 0) 1 0')`,
    'an update without rules removes the styles',
  );
  same(await evaluate(`errors`), [], 'no error event of the view');
  same(
    requested.filter((path) => path === '/card.web.bundle').length,
    1,
    'the card is requested once',
  );
}

await runCheckPage({
  name: 'hot update check',
  needs: ['client/index.js', 'decode-worker/index.js'],
  html,
  async prepare() {
    session.listen(watchWorkers);
    await session.send('Target.setAutoAttach', {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: true,
    });
  },
  serve(url) {
    requested.push(url.pathname);
    return url.pathname === '/card.web.bundle'
      ? { text: buffer, type: 'application/octet-stream' }
      : undefined;
  },
  run,
});
