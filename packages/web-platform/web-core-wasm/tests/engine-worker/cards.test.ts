// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What a card has in the engine's Worker: names of its own, errors that are its
// own, the page's modules, one flush for the answers about several pictures, and
// nothing that goes on once it is closed.
//
// Each test ends by closing its cards, after which every engine must have been
// freed once and called no more (`EngineWorkerProgram.end`).
//
// The cards are Lynx XML with a main-thread script, because they are about what
// the text of a script reads, throws and leaves running.

import { encode as encodeBundle } from '@lynx-js/web-core/encode';
import { afterEach, beforeEach, expect, rstest, test } from '@rstest/core';

import { bundleSections } from '../support/bundle-sections.ts';
import {
  allFreed,
  encode,
  type EngineWorkerProgram,
  eventually,
  type PageCard,
  scriptCard,
  startProgram,
  turn,
} from '../support/engine-worker.ts';
import { AT_START, START_NAMES } from '../support/start-names.ts';

const BOX = `
const box = (id, style) => {
  const element = __CreateView(0)
  __SetID(element, id)
  __SetInlineStyles(element, style)
  return element
}
`;

const PLAIN = scriptCard(`${BOX}
globalThis.renderPage = () => {
  __AppendElement(__CreatePage('0', 0), box('drawn', 'width: 30px; height: 20px'))
}`);

/** Longer than a frame of the harness: what would go on has gone on by then. */
const QUIET_MS = 100;
const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

let program: EngineWorkerProgram;
const logged = [
  rstest.spyOn(console, 'error'),
  rstest.spyOn(console, 'warn'),
];

beforeEach(async () => {
  for (const spy of logged) spy.mockReset();
  program = await startProgram();
});
afterEach(async () => {
  await program.end();
  for (const spy of logged) expect(spy).not.toHaveBeenCalled();
});

test('a script has names of its own, and those of the Worker are out of its reach', async () => {
  const card = await program.show(scriptCard(`
const thrown = (run) => { try { run(); return 'nothing' } catch (error) { return error.name } }
globalThis.written = 1
const read = written
written = 2
globalThis.renderPage = () => {
  __CreatePage('0', 0)
  const { queueMicrotask: queue, structuredClone: clone } = globalThis
  globalThis.queueMicrotask(() => {
    globalThis.names = {
      read,
      written: globalThis.written,
      self: self === globalThis,
      standard: globalThis.Object === Object,
      constructors: typeof globalThis.URL,
      clone: clone([1])[0] + globalThis.structuredClone([1])[0],
      receiver: typeof this,
      absent: [typeof navigator, typeof postMessage, typeof window, typeof document],
      unwritten: thrown(() => { neverWritten = 1 }),
      frames: typeof globalThis.requestAnimationFrame,
      now: globalThis.performance.now() > 0,
    }
  })
}`));
  await eventually(() => card.run('globalThis.names')).toEqual({
    read: 1,
    written: 2,
    self: true,
    standard: true,
    constructors: 'function',
    clone: 2,
    receiver: 'undefined',
    absent: ['undefined', 'undefined', 'undefined', 'undefined'],
    unwritten: 'ReferenceError',
    frames: 'function',
    now: true,
  });
  expect(card.errors).toEqual([]);
});

test('each card reads its own global of one name, and the Worker has none', async () => {
  const label = scriptCard(`
globalThis.renderPage = () => {
  __CreatePage('0', 0)
  globalThis.label = lynx.__globalProps.label
  Array = undefined
  globalThis['ownOf' + label] = true
}`);
  const [left, right] = await Promise.all(
    ['left', 'right'].map((label_) =>
      program.show(label, { globalProps: { label: label_ } })
    ),
  );
  const own = '[label, typeof ownOfleft, typeof ownOfright, typeof Array]';
  expect(left!.run(own)).toEqual(['left', 'boolean', 'undefined', 'undefined']);
  expect(right!.run(own))
    .toEqual(['right', 'undefined', 'boolean', 'undefined']);
  const names = ['label', 'ownOfleft', 'lynx', '__CreateView'];
  expect(names.filter((name) => name in globalThis)).toEqual([]);
  expect(typeof Array).toBe('function');
});

test('the first line of a script has the Lynx names, and replaces them for itself', async () => {
  const card = await program.show(scriptCard(START_NAMES), {
    globalProps: { first: 1 },
  });
  expect(card.run('atStart')).toEqual(AT_START);
  expect(card.run('created')).toBe(1);
  const update = async (id: number, data: unknown): Promise<void> => {
    card.post({ type: 'updateGlobalProps', id, data });
    await eventually(() => card.received)
      .toContainEqual({ type: 'updated', id, failed: false });
  };
  await update(1, { second: 2 });
  expect(card.run('props()')).toEqual({ first: 1, second: 2 });
  await update(2, { third: 3 });
  expect(card.run('props()')).toEqual({ first: 1, second: 2, third: 3 });
});

test('an entry that throws and rejections are errors of the card, which is drawn', async () => {
  const card = await program.show(scriptCard(`${BOX}
globalThis.renderPage = () => {
  __AppendElement(__CreatePage('0', 0), box('drawn', 'width: 30px; height: 20px'))
  Promise.reject(new TypeError('left'))
  Promise.reject({ uncloned: () => {}, toString: () => 'a function inside' })
}
throw new RangeError('entry')`));
  await eventually(() => card.errors).toEqual([
    'RangeError: entry',
    'TypeError: left',
    'Error: a function inside',
  ]);
  expect(card.sizeOf('drawn')).toEqual([30, 20]);
});

test('a rejection with two cards is reported by neither', async () => {
  const rejects = await program.show(scriptCard(`
globalThis.renderPage = () => { __CreatePage('0', 0) }`));
  const beside = await program.show(PLAIN);
  rejects.run(`void Promise.reject(new Error('whose'))`);
  await eventually(() => program.uncaught.map(String))
    .toEqual(['Error: whose']);
  await turn();
  expect([rejects.errors, beside.errors]).toEqual([[], []]);
  program.uncaught.length = 0;
});

test('a script reads the custom sections of its bundle', async () => {
  const content = { name: '深色', sizes: [1, 2] };
  const card = await program.show(encodeBundle({
    styleInfo: {},
    manifest: {},
    cardType: 'react',
    appType: 'card',
    pageConfig: {},
    lepusCode: {
      root: `
const read = globalThis.read = (key) => lynx.getCustomSectionSync(key)
globalThis.atStart = [read('theme'), read('text'), read('other')]
globalThis.renderPage = () => { __CreatePage('0', 0) }`,
    },
    customSections: { theme: { content }, text: { content: 'plain' } },
    elementTemplates: {},
  }));
  expect(card.run('atStart')).toEqual([content, 'plain', undefined]);
  expect(card.run(`read('theme') === atStart[0]`)).toBe(true);

  const none = await program.show(PLAIN);
  expect(none.run(`typeof lynx.getCustomSectionSync('theme')`))
    .toBe('undefined');
  expect(none.errors).toEqual([]);
});

test('the card\'s processData is not called when its bundle has enableJSDataProcessor', async () => {
  const processed = async (
    pageConfig: Record<string, string>,
  ): Promise<unknown> => {
    const card = await program.show(
      encodeBundle({
        styleInfo: {},
        manifest: {},
        cardType: 'react',
        appType: 'card',
        pageConfig,
        lepusCode: {
          root: `
globalThis.processData = (data) => ({ processed: data })
globalThis.renderPage = (data) => { globalThis.rendered = data; __CreatePage('0', 0) }`,
        },
        customSections: {},
        elementTemplates: {},
      }),
      { initData: { seed: 1 } },
    );
    expect(card.errors).toEqual([]);
    return card.run('rendered');
  };
  expect(await processed({})).toEqual({ processed: { seed: 1 } });
  expect(await processed({ enableJSDataProcessor: 'true' }))
    .toEqual({ seed: 1 });
});

test('a bundle without an entry ends the card with an error', async () => {
  const card = program.open();
  card.start(encodeBundle({
    styleInfo: {},
    manifest: {},
    cardType: 'react',
    appType: 'card',
    pageConfig: {},
    lepusCode: {},
    customSections: {},
    elementTemplates: {},
  }));
  await eventually(() => card.received).toContainEqual(
    expect.objectContaining({
      type: 'error',
      message: expect.stringContaining('has no main-thread entry (`root`)'),
    }),
  );
  await turn();
  expect(card.ops).toEqual([]);
});

test('a script walks the tree and makes a component', async () => {
  const card = await program.show(scriptCard(`
globalThis.renderPage = () => {
  const page = __CreatePage('0', 0)
  const component = __CreateComponent(__GetElementUniqueID(page), 'c1', 5, 'lazy', 'Name')
  const parent = __GetElementUniqueID(component)
  const [first, last] = [__CreateView(parent), __CreateText(parent)]
  __AppendElement(last, __CreateRawText('text'))
  __AppendElement(page, component)
  __AppendElement(component, first)
  __AppendElement(component, last)
  __AddClass(first, 'a')
  __AddClass(first, 'b')
  globalThis.walked = [
    __GetParent(page),
    __GetParent(component) === page,
    __FirstElement(component) === first,
    __LastElement(component) === last,
    __NextElement(first) === last,
    __NextElement(last),
    __GetAttributes(component),
    __GetAttributes(first),
  ]
}`));
  expect(card.run('walked')).toEqual([
    null,
    true,
    true,
    true,
    true,
    null,
    { 'l-e-name': 'lazy', name: 'Name' },
    { 'l-css-id': '5', class: 'a b' },
  ]);
  expect(card.errors).toEqual([]);
});

test('a page of markup is drawn and the script beside it has run', async () => {
  const card = await program.show(encode(
    `<lynx engine-version="4.2"><page><view id="drawn" style="width: 30px; height: 20px"/></page><script thread="main">globalThis.ran = (globalThis.ran ?? 0) + 1</script></lynx>`,
  ));
  expect(card.sizeOf('drawn')).toEqual([30, 20]);
  expect(card.run('ran')).toBe(1);
});

const module = (text: string): string =>
  `data:text/javascript,${encodeURIComponent(text)}`;

test('the page\'s modules are read by name, as the last map has them', async () => {
  const { promise: held, resolve: release } = Promise.withResolvers<void>();
  Object.assign(globalThis, { held });
  const bare = module(`export const name = 'bare'`);
  const state = module(
    `let calls = 0; export default { invoke: () => calls += 1 }`,
  );
  const source = scriptCard(`
const read = globalThis.read = (name) => lynx.module(name)?.invoke?.('get', 1) ?? lynx.module(name)?.name ?? typeof lynx.module(name)
globalThis.atStart = ['device', 'bare', 'gone', 'other'].map(read)
globalThis.renderPage = () => { __CreatePage('0', 0) }`);
  const gone = module(`throw new TypeError('no module')`);
  const card = await program.show(source, {
    mainThreadModules: {
      device: module(
        `export default { invoke: (method, ...given) => [method, ...given] }`,
      ),
      bare,
      gone,
    },
  });
  expect(card.run('atStart'))
    .toEqual([['get', 1], 'bare', 'undefined', 'undefined']);
  expect(card.received.filter(({ type }) => type === 'moduleFailed')).toEqual([
    {
      type: 'moduleFailed',
      name: 'gone',
      url: gone,
      error: expect.objectContaining({ message: 'no module' }),
    },
  ]);

  const set = (modules: Record<string, string>): void => {
    card.post({ type: 'mainThreadModules', modules });
  };
  const names = `['device', 'bare', 'other'].map(read)`;
  set({
    bare,
    other: module(`await globalThis.held; export const name = 'held'`),
  });
  await eventually(() => card.run(names))
    .toEqual(['undefined', 'bare', 'undefined']);
  release();
  await eventually(() => card.run(names))
    .toEqual(['undefined', 'bare', 'held']);

  const beside = await program.show(source, { mainThreadModules: { state } });
  set({ state });
  await eventually(() => card.run(`typeof lynx.module('state')`))
    .toBe('object');
  // One module and its state for both.
  expect([beside, card, beside].map((each) => each.run(`read('state')`)))
    .toEqual([1, 2, 3]);
});

test('one flush lays out every picture before the load events, in the order of the answers', async () => {
  const card = await program.show(
    scriptCard(`globalThis.renderPage = () => { __CreatePage('0', 0) }`),
  );
  const engine = await program.engineOf(card);
  const { exports } = card.engine;
  const calls = { flush: 0, tick: 0 };
  for (const name of ['flush', 'tick'] as const) {
    const call = exports[`engine_${name}`]!;
    exports[`engine_${name}`] = (...values) => {
      calls[name] += 1;
      return call(...values);
    };
  }
  const loads: unknown[] = [];
  Object.assign(tap.scopes.get(card.number)!, {
    loaded: (turn: number, node: number) => {
      loads.push([
        turn,
        // Each member as its length, a colon and its text.
        engine.laidOutRect(node).includes(`2:${10 + turn}2:10`),
        { ...calls },
      ]);
    },
  });
  const answers = [5, 4, 3, 2, 1, 0];
  // The answers of the page come before the frame after the flush.
  card.onMessage = ({ type }) => {
    if (type !== 'flush') return;
    card.onMessage = undefined;
    Object.assign(calls, { flush: 0, tick: 0 });
    for (const turn of answers) {
      const source = `/${turn}.png`;
      card.post({
        type: 'pictureEvent',
        kind: 'loaded',
        source,
        width: 10 + turn,
        height: 10,
      });
      card.post({ type: 'pictureEvent', kind: 'ready', source });
    }
  };
  card.run(`(() => {
    for (let turn = 0; turn < 6; turn += 1) {
      const picture = __CreateElement('image', 0)
      __SetAttribute(picture, 'auto-size', '')
      __AddInlineStyle(picture, 'flex-shrink', '0')
      __AddInlineStyle(picture, 'align-self', 'flex-start')
      __SetAttribute(picture, 'src', '/' + turn + '.png')
      __AddEventListener(picture, 'load', () => { loaded(turn, __GetElementUniqueID(picture)) }, {})
      __AppendElement(__GetPageElement(), picture)
    }
    __FlushElementTree()
  })()`);
  await eventually(() => loads)
    .toEqual(answers.map((turn) => [turn, true, { flush: 0, tick: 1 }]));
});

test('a frame callback is called once with the time, commits what it changed and reports what it threw', async () => {
  const beside = await program.show(PLAIN);
  const card = await program.show(scriptCard(`${BOX}
globalThis.log = []
globalThis.renderPage = () => {
  const drawn = box('drawn', 'width: 30px; height: 20px')
  __AppendElement(__CreatePage('0', 0), drawn)
  let cancelled
  requestAnimationFrame((time) => {
    log.push(['first', typeof time])
    cancelAnimationFrame(cancelled)
    lynx.requestAnimationFrame(() => log.push(['nested']))
    throw new TypeError('frame')
  })
  cancelled = lynx.requestAnimationFrame(() => log.push(['cancelled']))
  requestAnimationFrame(() => {
    log.push(['last'])
    __AddInlineStyle(drawn, 'width', '40px')
  })
  try { requestAnimationFrame(null) } catch (error) { log.push([error.name]) }
}`));
  expect(card.run('requestAnimationFrame === lynx.requestAnimationFrame'))
    .toBe(true);
  await eventually(() => card.run('log')).toEqual([
    ['TypeError'],
    ['first', 'number'],
    ['last'],
    ['nested'],
  ]);
  // The callback did not flush.
  await eventually(() => card.sizeOf('drawn')).toEqual([40, 20]);
  expect([card.errors, beside.errors]).toEqual([['TypeError: frame'], []]);
});

test('a timer passes its arguments, is cleared by its id, commits what it changed and reports what it threw', async () => {
  const beside = await program.show(PLAIN);
  const card = await program.show(scriptCard(`${BOX}
globalThis.log = []
globalThis.renderPage = () => {
  const drawn = box('drawn', 'width: 30px; height: 20px')
  __AppendElement(__CreatePage('0', 0), drawn)
  setTimeout((...given) => {
    log.push(given)
    __AddInlineStyle(drawn, 'width', '40px')
  }, 0, 1, 'two')
  let turns = 0
  const interval = lynx.setInterval((step) => {
    turns += step
    if (turns < 6) return
    clearInterval(interval)
    log.push(turns)
  }, 1, 2)
  clearTimeout(setTimeout(() => log.push('cleared')))
  clearTimeout(String(setTimeout(() => log.push('cleared by text'))))
  clearTimeout()
  setTimeout(() => { throw new TypeError('timer') })
}`));
  await eventually(() => card.run('log')).toEqual([[1, 'two'], 6]);
  // The callback did not flush.
  await eventually(() => card.sizeOf('drawn')).toEqual([40, 20]);
  await wait(QUIET_MS);
  expect(card.run('log')).toHaveLength(2);
  expect([card.errors, beside.errors]).toEqual([['TypeError: timer'], []]);
});

test('a timer calls its handler with the global object of the card', async () => {
  const card = await program.show(scriptCard(`
globalThis.log = []
globalThis.renderPage = () => {
  __CreatePage('0', 0)
  setTimeout(function (given) { log.push(['timeout', this === globalThis, given]) }, 0, 1)
  const interval = setInterval(function (given) {
    clearInterval(interval)
    log.push(['interval', this === globalThis, given])
  }, 20, 2)
}`));
  await eventually(() => card.run('log')).toEqual([
    ['timeout', true, 1],
    ['interval', true, 2],
  ]);
  expect(card.errors).toEqual([]);
});

test('what a card does as its bundles come is committed, and a failed one is asked for again', async () => {
  const card = await program.show(scriptCard(`${BOX}
globalThis.log = []
globalThis.renderPage = () => {
  const drawn = globalThis.drawn = box('drawn', 'width: 30px; height: 20px')
  __AppendElement(__CreatePage('0', 0), drawn)
}
globalThis.fetchAll = () => {
  const bundle = lynx.fetchBundle('lazy.web.bundle')
  log.push(bundle.wait(1).code)
  bundle.then(({ code, errorMsg }) => {
    log.push([code, errorMsg])
    __AddInlineStyle(drawn, 'width', code === 0 ? '40px' : '50px')
  })
}`));
  const loads: unknown[] = [];
  card.answers = (call, url) => {
    loads.push([call, url]);
    if (loads.length === 1) throw new Error('offline');
    return { sections: bundleSections(PLAIN), manifest: {} };
  };
  card.run('fetchAll()');
  await eventually(() => card.sizeOf('drawn')).toEqual([50, 20]);
  card.run('fetchAll()');
  await eventually(() => card.sizeOf('drawn')).toEqual([40, 20]);
  expect(card.run(`lynx.fetchBundle('/lazy.web.bundle').wait(1).code`)).toBe(0);
  expect(card.run('log')).toEqual([-2, [-1, 'offline'], -2, [0, '']]);
  const load = ['loadBundle', 'http://page.test/lazy.web.bundle'];
  expect(loads).toEqual([load, load]);

  // A callback that throws, as one of any promise.
  card.run(
    `void lynx.fetchBundle('lazy.web.bundle').then(() => { throw new TypeError('bundle') })`,
  );
  await eventually(() => card.errors).toEqual(['TypeError: bundle']);
});

test('the timers and the frames of a closed card end', async () => {
  const card = await program.show(scriptCard(`
globalThis.counts = { interval: 0, frame: 0 }
globalThis.renderPage = () => {
  __CreatePage('0', 0)
  setInterval(() => { counts.interval += 1 }, 1)
  const frame = () => { counts.frame += 1; lynx.requestAnimationFrame(frame) }
  frame()
}`));
  const counts = card.run<Record<string, number>>('counts');
  await eventually(() => counts['interval']! > 3 && counts['frame']! > 3)
    .toBe(true);
  card.close();
  await allFreed();
  const stopped = { ...counts };
  await wait(QUIET_MS);
  expect(counts).toEqual(stopped);
});

/** Each loop goes on by itself until a call of the engine throws. */
const OUTLIVES = scriptCard(`${BOX}
globalThis.renderPage = () => {
  const drawn = box('drawn', 'width: 30px; height: 20px')
  const page = __CreatePage('0', 0)
  __AppendElement(page, drawn)
  let turn = 0
  const runs = globalThis.runs = { promise: 0, timer: 0, frame: 0, port: 0, rectangle: 0, bundle: 0 }
  const use = (name) => {
    runs[name] += 1
    turn += 1
    __AddInlineStyle(drawn, 'width', (30 + turn % 7) + 'px')
    __FlushElementTree()
  }
  const forever = async (name, wait) => { for (;;) { await wait(); use(name) } }
  forever('promise', () => fetch('data:,'))
  forever('rectangle', () => new Promise((resolve) => __InvokeUIMethod(drawn, 'boundingClientRect', {}, resolve)))
  forever('bundle', () => new Promise((resolve) => lynx.fetchBundle('/none' + turn + '.web.bundle').then(resolve, resolve)))
  setInterval(() => use('timer'), 1)
  const frame = () => { requestAnimationFrame(frame); use('frame') }
  frame()
  const { port1, port2 } = new MessageChannel()
  port1.onmessage = () => { use('port'); port2.postMessage(0) }
  port2.postMessage(0)
}`);
const LOOPS = ['promise', 'timer', 'frame', 'port', 'rectangle', 'bundle'];

test('code that outlives its card goes on with nothing and reaches no freed engine', async () => {
  const beside = await program.show(PLAIN);
  const closed: PageCard[] = [];
  // Each card is closed at the flush after which one of its loops has run so often.
  for (const loop of LOOPS) {
    for (const times of [1, 2, 5, 10]) {
      const card = program.open();
      const over = new Promise<void>((resolve) => {
        card.onMessage = () => {
          if (card.run<number>(`globalThis.runs?.${loop} ?? 0`) < times) return;
          card.onMessage = undefined;
          card.close();
          resolve();
        };
      });
      card.start(OUTLIVES);
      await over;
      closed.push(card);
    }
  }
  await eventually(() => closed.every(({ engine }) => engine.freed > 0))
    .toBe(true);
  const runs = () =>
    closed.map((card) => card.run<Record<string, number>>('({ ...runs })'));
  // A loop the Worker does not hold, as that of the card's own port, has one more
  // run after the close: the one in which the call of the engine throws.
  await wait(QUIET_MS);
  const ended = runs();
  await wait(QUIET_MS);
  expect(runs()).toEqual(ended);
  for (const loop of LOOPS) {
    expect(Math.max(...ended.map((each) => each[loop]!)), loop)
      .toBeGreaterThanOrEqual(10);
  }
  const quiet = () => {
    expect([
      program.uncaught,
      closed.flatMap(({ errors }) => errors),
      beside.errors,
      tap.late,
    ]).toEqual([[], [], [], 0]);
  };
  quiet();

  // Every function of a closed card's scope, with an element and without.
  const scope = tap.scopes.get(closed.at(-1)!.number) as Record<
    string,
    unknown
  >;
  const refused = new Set<string>();
  for (const name of Object.keys(scope)) {
    const call = scope[name];
    if (!name.startsWith('_') || typeof call !== 'function') continue;
    for (const given of [[], [0], ['view', 0], [{}, 'name', 'value']]) {
      try {
        call(...given);
      } catch (error) {
        if ((error as Error).message === 'the card is closed') {
          refused.add(name);
        }
      }
    }
  }
  expect(refused.size).toBeGreaterThan(5);
  expect([...refused]).toEqual(
    expect.arrayContaining(['__CreateView', '__FlushElementTree']),
  );
  await wait(QUIET_MS);
  quiet();
});
