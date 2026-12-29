// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// `:active` and `:hover` of a card's rules in a real Chrome, under real mouse
// and touch input sent over the DevTools protocol.
//
//   pnpm turbo build --filter @lynx-js/web-core-wasm
//   node scripts/pointer-state-check.ts [--chrome <path>]
//
// The card is `web-core-wasm-pointer-state`: a box is red while it is active
// and half transparent while it is hovered. What is read is the drawn
// element's computed style. The page records what each flush leaves of the
// two styles (one record per task that changed the shadow root), so a state
// that lasted for one flush only is seen, and the `event` messages posted to
// the engine, so an extra one is seen too. The events of a press that moves
// off the picture show that the browser drags no image. A second card,
// `web-core-wasm-weight`, has no such rule: no pointer listener and no
// message.

import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  check,
  evaluate,
  lynxViewTag,
  mouse,
  type Point,
  runCheckPage,
  same,
  session,
  touch,
  waitFor,
} from './chrome-check.ts';
import { ENGINE_TAP } from './engine-tap.ts';

const CARD = 'web-core-wasm-pointer-state';
const PLAIN = 'web-core-wasm-weight';
const fixtures = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../web-core-wasm-fixtures/dist',
);
const roboto = path.resolve(
  fixtures,
  '../../web-core-engine/tests/fixtures/Roboto-Regular.ttf',
);
const bundleOf = (card: string): string =>
  path.join(fixtures, card, `${card}.web-${card}.bundle`);
for (const card of [CARD, PLAIN]) {
  if (!existsSync(bundleOf(card))) {
    throw new Error(
      'the card is missing: run `pnpm turbo build --filter @lynx-js/web-core-wasm-fixtures` first',
    );
  }
}

/** A flush that would follow the last report has been applied by then. */
const SETTLE_MS = 200;
/** How long a press is held before the mouse moves out of the view. */
const HOLD_MS = 200;
/** A point of the page outside the view. */
const OUTSIDE = { x: 600, y: 400 };

const pageScript = String.raw`
const POINTER = new Set(['pointerdown', 'pointerup', 'pointercancel', 'pointerover', 'pointerout'])
window.listeners = []
for (const target of [ShadowRoot.prototype, document]) {
  const { addEventListener } = target
  target.addEventListener = function (name, ...rest) {
    if (POINTER.has(name)) listeners.push(name)
    return addEventListener.call(this, name, ...rest)
  }
}
window.posted = []
${ENGINE_TAP}
window.engineSent = (engine, message) => {
  if (message.type === 'event') posted.push([message.name, message.target !== null])
}
window.cancelled = 0
window.addEventListener('pointercancel', () => { cancelled += 1 }, true)
window.pressed = []
for (const name of ['pointerdown', 'pointerup', 'pointercancel', 'dragstart']) window.addEventListener(name, () => pressed.push(name), true)
const { addEngineFont } = await import('/dist/runtime/fonts.js')
await addEngineFont('Roboto', '/fonts/Roboto-Regular.ttf')
await import('/dist/client/index.js')
window.errors = []
window.openCard = (name) => {
  document.querySelector('${lynxViewTag}')?.remove()
  listeners.length = posted.length = errors.length = 0
  window.records = []
  const view = document.createElement('${lynxViewTag}')
  view.style.cssText = 'position: absolute; left: 50px; top: 50px; width: 200px; height: 300px'
  view.url = '/cards/' + name
  view.addEventListener('error', (event) => errors.push(String(event.detail.error)))
  document.body.append(view)
  const watch = () => {
    if (view.shadowRoot === null) return requestAnimationFrame(watch)
    new MutationObserver(() => {
      const now = JSON.stringify(state())
      if (records.at(-1) !== now) records.push(now)
    }).observe(view.shadowRoot, { subtree: true, childList: true, attributes: true })
  }
  watch()
}
window.target = (id) => document.querySelector('${lynxViewTag}')?.shadowRoot?.getElementById(id) ?? null
const NAMES = ['first', 'second', 'heard', 'tall', 'picture']
const which = (property, value) => NAMES.filter((id) => target(id) && getComputedStyle(target(id))[property] === value)
window.state = () => ({ active: which('backgroundColor', 'rgb(255, 0, 0)'), hovered: which('opacity', '0.5') })
window.middle = (id) => {
  const { left, top, width } = target(id).getBoundingClientRect()
  return { x: left + width / 2, y: top + 20 }
}
window.ready = true
`;

interface State {
  active: string[];
  hovered: string[];
}

const middle = (id: string): Promise<Point> =>
  evaluate<Point>(`middle('${id}')`);

/** Waits for the state and that no later flush changes it. */
async function expectState(
  active: string[],
  hovered: string[],
  what: string,
): Promise<void> {
  const expected = JSON.stringify({ active, hovered } satisfies State);
  await waitFor(
    `JSON.stringify(state()) === ${JSON.stringify(expected)}`,
    `${what}: ${expected}`,
    3000,
  );
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
  same(await evaluate<State>('state()'), JSON.parse(expected), what);
}

/** Forgets the messages and the flushes so far, runs `step`, and gives what it made. */
async function during(
  step: () => Promise<void>,
): Promise<{ posted: [string, boolean][]; records: State[] }> {
  await evaluate('void (posted.length = records.length = 0)');
  await step();
  return evaluate(
    '({ posted, records: records.map((record) => JSON.parse(record)) })',
  );
}

async function open(card: string, drawn: string): Promise<void> {
  await mouse('mouseMoved', OUTSIDE);
  await evaluate(`openCard('${card}')`);
  await waitFor(drawn, `${card} is drawn`);
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
}

async function withMouse(): Promise<void> {
  const [first, second] = [await middle('first'), await middle('second')];
  await expectState([], [], 'at rest');

  const entered = await during(async () => {
    await mouse('mouseMoved', first);
    await expectState([], ['first'], 'the mouse over a box');
  });
  same(
    entered.posted,
    [['pointerover', true]],
    'one message as the mouse enters',
  );

  const moved = await during(async () => {
    await mouse('mouseMoved', second);
    await expectState([], ['second'], 'the mouse over the next box');
  });
  same(
    moved.posted,
    [['pointerover', true]],
    'one message for a move between two boxes',
  );
  same(
    moved.records,
    [{ active: [], hovered: ['second'] }],
    'the flushes of a move between two boxes',
  );

  const left = await during(async () => {
    await mouse('mouseMoved', OUTSIDE);
    await expectState([], [], 'the mouse out of the view');
  });
  same(left.posted, [['pointerout', true]], 'one message as the mouse leaves');

  await mouse('mouseMoved', first);
  await mouse('mousePressed', first);
  await expectState(['first'], ['first'], 'a press');
  await mouse('mouseMoved', second, true);
  await expectState(
    ['first'],
    ['second'],
    'the pressed mouse over the next box',
  );
  await mouse('mouseReleased', second);
  await expectState([], ['second'], 'the release over another box');
  same(
    await evaluate<string>('getSelection().type'),
    'None',
    'a press that moves between boxes selects nothing',
  );

  // On a selection, a press that moves makes Chrome drag the selection and send
  // `pointercancel`: at once in CI's Linux Chrome, on macOS only for a held
  // press. The press is held so that a run on macOS would meet the same.
  await mouse('mouseMoved', first);
  await mouse('mousePressed', first);
  await new Promise((resolve) => setTimeout(resolve, HOLD_MS));
  await mouse('mouseMoved', OUTSIDE, true);
  await expectState(['first'], [], 'the pressed mouse out of the view');
  const released = await during(async () => {
    await mouse('mouseReleased', OUTSIDE);
    await expectState([], [], 'the release over the page around the view');
  });
  same(
    released.posted,
    [['pointerup', false]],
    'a release outside the view has no target',
  );
  const elsewhere = await during(async () => {
    await mouse('mousePressed', OUTSIDE);
    await mouse('mouseReleased', OUTSIDE);
    await expectState([], [], 'a press on the page around the view');
  });
  same(
    elsewhere.posted,
    [],
    'a press on the page around the view posts nothing',
  );

  await mouse('mouseMoved', first);
  await mouse('mousePressed', first);
  await expectState(
    ['first'],
    ['first'],
    'the press before leaving the window',
  );
  const beyond = { x: -30, y: -30 };
  await mouse('mouseMoved', beyond, true);
  await mouse('mouseReleased', beyond);
  await expectState([], [], 'the release outside the window');
}

/** An `<img>` is draggable by default, whatever its `user-select` is. */
async function withPicture(): Promise<void> {
  await waitFor(
    `target('picture').complete && target('picture').naturalWidth > 0`,
    'the picture',
  );
  const [picture, first] = [await middle('picture'), await middle('first')];
  await mouse('mouseMoved', picture);
  await evaluate('void (pressed.length = 0)');
  await mouse('mousePressed', picture);
  await new Promise((resolve) => setTimeout(resolve, HOLD_MS));
  await mouse('mouseMoved', first, true);
  await expectState(
    ['picture'],
    ['first'],
    'the mouse pressed on the picture over a box',
  );
  await mouse('mouseReleased', first);
  await expectState([], ['first'], 'its release');
  same(
    await evaluate<string[]>('pressed'),
    ['pointerdown', 'pointerup'],
    'the events of a press on a picture that moves',
  );
}

/** The events `#heard` hears, which are the browser's own whatever the states ask for. */
async function withListeners(): Promise<void> {
  const [heard, second] = [await middle('heard'), await middle('second')];
  const log = async (expected: string, what: string): Promise<void> => {
    await waitFor(
      `target('log').textContent.replaceAll('\\n', '').trim() === '${expected}'`,
      `${what}: ${expected}`,
      3000,
    );
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    same(
      await evaluate<string>(
        `target('log').textContent.replaceAll('\\n', '').trim()`,
      ),
      expected,
      what,
    );
  };
  await evaluate(`target('listen').click()`);
  await waitFor(
    `getComputedStyle(target('listen')).backgroundColor === 'rgb(0, 0, 255)'`,
    'the box to listen',
  );
  await mouse('mouseMoved', heard);
  await mouse('mousePressed', heard);
  await expectState(['heard'], ['heard'], 'a press on a box with listeners');
  await mouse('mouseReleased', heard);
  await log('over down up', 'a click on it');
  const crossed = await during(async () => {
    await mouse('mouseMoved', second);
    await log('over down up out', 'the mouse out of it');
  });
  same(
    crossed.posted,
    [['pointerout', true], ['pointerover', true]],
    'both events of the crossing are reported',
  );
  check(
    crossed.records.every(({ hovered }) => hovered.length === 1),
    `a flush of the crossing hovers one box: ${
      JSON.stringify(crossed.records)
    }`,
  );
  await mouse('mouseMoved', heard);
  await mouse('mousePressed', heard);
  await mouse('mouseMoved', OUTSIDE, true);
  await mouse('mouseReleased', OUTSIDE);
  await expectState([], [], 'its press released outside the view');
  await log(
    'over down up out over down out',
    'a release outside the view is not heard',
  );
}

async function withTouch(): Promise<void> {
  await session.send('Emulation.setTouchEmulationEnabled', {
    enabled: true,
    maxTouchPoints: 2,
  });
  const [first, second, tall] = [
    await middle('first'),
    await middle('second'),
    await middle('tall'),
  ];
  await touch('touchStart', [first]);
  await expectState(['first'], ['first'], 'a finger down');
  await touch('touchStart', [first, second]);
  await expectState(
    ['first'],
    ['second'],
    'a second finger down starts no press',
  );
  await touch('touchEnd', []);
  await expectState([], [], 'both fingers up');

  await evaluate('void (cancelled = 0)');
  await touch('touchStart', [tall]);
  await expectState(['tall'], ['tall'], 'a finger down on a scroller');
  for (let step = 1; step <= 6; step++) {
    await touch('touchMove', [{ x: tall.x, y: tall.y - step * 10 }]);
  }
  await expectState([], ['tall'], 'the finger that scrolls');
  same(await evaluate('cancelled'), 0, 'which the browser does not cancel');
  await touch('touchEnd', []);
  await expectState([], [], 'the finger that scrolled up');
  await session.send('Emulation.setTouchEmulationEnabled', { enabled: false });
}

async function run(): Promise<void> {
  await open(CARD, `target('first')?.getBoundingClientRect().height === 40`);
  same(
    (await evaluate<string[]>('listeners')).toSorted(),
    [
      'pointercancel',
      'pointercancel',
      'pointerdown',
      'pointerout',
      'pointerover',
      'pointerup',
      'pointerup',
    ],
    'one listener per event, and the release on the document too',
  );
  await withMouse();
  await withPicture();
  await withListeners();
  await withTouch();
  same(await evaluate<string[]>('errors'), [], 'no error event');

  await open(
    PLAIN,
    `(document.querySelector('${lynxViewTag}')?.shadowRoot?.textContent ?? '').trim() !== ''`,
  );
  same(
    await evaluate<string[]>('listeners'),
    [],
    'a card with no such rule has no pointer listener',
  );
  const inside = { x: 60, y: 60 };
  await mouse('mouseMoved', inside);
  await mouse('mousePressed', inside);
  await mouse('mouseReleased', OUTSIDE);
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
  same(await evaluate<unknown[]>('posted'), [], 'and posts no event');
}

await runCheckPage({
  name: 'pointer-state check',
  needs: [
    'client/index.js',
    'engine-worker/index.js',
    'engine/web_core_wasm.js',
    'engine/web_core_wasm_bg.wasm',
  ],
  html:
    `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin: 0"><script type="module">${pageScript}</script></body></html>`,
  serve: (url) => {
    if (url.pathname === '/fonts/Roboto-Regular.ttf') return { file: roboto };
    if (url.pathname === '/media/picture.svg') {
      return {
        text:
          '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"/>',
        type: 'image/svg+xml',
      };
    }
    return url.pathname.startsWith('/cards/')
      ? { file: bundleOf(url.pathname.slice('/cards/'.length)) }
      : undefined;
  },
  metrics: { width: 800, height: 600 },
  run,
});
