// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What a card in the engine's Worker and its background script tell each other
// (`ts/engine-worker/background-thread.ts`, `background-handlers.ts`), with the
// test in the place of web-core's background Worker and of the page: the order
// at the start and at the end, which endpoint each message comes by, and how each
// call of the script is answered.
//
// What a query answers is the built-ins' (`background-queries.test.ts` and
// `intersection-observer.test.ts` of `web-core-wasm-builtins`). Here one of each
// kind goes the whole way, through the real engine.

import { afterEach, beforeEach, expect, rstest, test } from '@rstest/core';

import {
  callLepusMethodEndpoint,
  dispatchCoreContextOnBackgroundEndpoint,
  dispatchDevtoolEventOnBackgroundEndpoint,
  dispatchDevtoolEventOnMainThreadEndpoint,
  dispatchFetchEventEndpoint,
  dispatchI18nResourceEndpoint,
  dispatchIntersectionObserverEventEndpoint,
  dispatchJSContextOnMainThreadEndpoint,
  dispatchLynxViewEventEndpoint,
  dispatchNapiModuleEndpoint,
  dispatchNativeModuleEventEndpoint,
  disposeEndpoint,
  fetchExternalBundleEndpoint,
  getFieldsEndpoint,
  getPathInfoEndpoint,
  intersectionObserverCommandEndpoint,
  invokeUIMethodEndpoint,
  napiModulesCallEndpoint,
  nativeModulesCallEndpoint,
  publishEventEndpoint,
  queryComponentEndpoint,
  reloadEndpoint,
  reportErrorEndpoint,
  requestAnimationFrameEndpoint,
  selectComponentEndpoint,
  sendGlobalEventEndpoint,
  setNativePropsEndpoint,
  switchExposureServiceEndpoint,
  triggerComponentEventEndpoint,
  triggerElementMethodEndpoint,
  updateDataEndpoint,
  updateGlobalPropsEndpoint,
} from '@lynx-js/web-core/endpoints';

import type { EngineToMain } from '../../ts/runtime/protocol.ts';
import { bundleSections } from '../support/bundle-sections.ts';
import {
  type EngineWorkerProgram,
  eventually,
  type PageCard,
  scriptCard,
  startProgram,
  turn,
} from '../support/engine-worker.ts';

const CARD = scriptCard(`
globalThis.renderPage = (data) => {
  const page = __CreatePage('0', 0)
  const box = globalThis.box = __CreateView(0)
  __SetID(box, 'box')
  __SetInlineStyles(box, 'width: 30px; height: 20px')
  __AddEvent(box, 'bindEvent', 'tap', 'onTap')
  const text = __CreateText(0)
  __AppendElement(text, __CreateRawText('a'))
  const audio = __CreateElement('x-audio-tt', 0)
  __SetID(audio, 'audio')
  const component = __CreateComponent(0, 'c-1', 0, '', 'card', '/', {}, {})
  __SetID(component, 'component')
  for (const child of [box, text, audio, component]) __AppendElement(page, child)
  globalThis.log = []
  lynx.getJSContext().addEventListener('message', ({ data }) => log.push(data))
}
globalThis.processData = (data, name) => ({ ...data, name })
globalThis.twice = (value) => {
  if (value === undefined) throw new Error('no value')
  __SetInlineStyles(box, 'width: ' + 2 * value + 'px; height: 20px')
  return 2 * value
}`);

/** web-core's `IdentifierType`. */
const SELECTOR = 0;

let program: EngineWorkerProgram;
const error = rstest.spyOn(console, 'error');

beforeEach(async () => {
  error.mockReset();
  program = await startProgram();
});
afterEach(async () => {
  await program.end();
  expect(error).not.toHaveBeenCalled();
});

/** A card that is drawn and whose background script runs. */
async function running(
  more?: Parameters<EngineWorkerProgram['show']>[1],
): Promise<PageCard> {
  const card = await program.show(CARD, more);
  await eventually(() => card.told.map(([name]) => name)).toContain('start');
  card.told.length = 0;
  return card;
}

/** The messages of one kind a card has sent the page. */
const sent = <Type extends EngineToMain['type']>(
  { received }: PageCard,
  type: Type,
) =>
  received.filter((message): message is Extract<EngineToMain, { type: Type }> =>
    message.type === type
  );

/** What a card asked of the page. */
const requests = (card: PageCard) =>
  sent(card, 'pageRequest').map(({ call, args }) => [call, ...args]);

/** What `console.error` was given, which is then expected. */
function logged(): string[] {
  const texts = error.mock.calls.map(([thrown]) => String(thrown));
  error.mockReset();
  return texts;
}

test('the page starts the background script with the processed data, which runs once it has its scripts', async () => {
  const manifest = { '/app-service.js': 'blob:app' };
  const card = program.open();
  card.start(CARD, { manifest, initData: { a: 1 }, processorName: 'first' });
  await eventually(() => card.told).toEqual([
    ['updateBTSChunkEndpoint', '/card.web.bundle', manifest],
    ['start'],
  ]);
  const [start, ...others] = sent(card, 'startBackground');
  expect(others).toEqual([]);
  expect(start!.initData).toEqual({ a: 1, name: 'first' });
  expect(start!.systemInfo).toMatchObject({ pixelWidth: 800 });
  await card.drawn();
});

test('what the script and the element tell the background script comes by web-core\'s endpoints', async () => {
  const options = { locale: 'en', channel: 'c' };
  const card = await running({
    i18nResources: [{ options, resource: { hello: 'hi' } }],
  });
  card.hear(
    dispatchCoreContextOnBackgroundEndpoint,
    dispatchDevtoolEventOnBackgroundEndpoint,
    dispatchI18nResourceEndpoint,
    dispatchNapiModuleEndpoint,
    dispatchNativeModuleEventEndpoint,
    publishEventEndpoint,
    sendGlobalEventEndpoint,
    updateDataEndpoint,
    updateGlobalPropsEndpoint,
  );
  const send = async (told: unknown[], tell: () => void) => {
    card.told.length = 0;
    tell();
    await eventually(() => card.told).toEqual([told]);
  };
  await send(['sendGlobalEventEndpoint', 'e', [1]], () => {
    card.post({
      type: 'sendToBackground',
      call: 'sendGlobalEvent',
      name: 'e',
      data: [1],
    });
  });
  await send(
    ['dispatchDevtoolEventOnBackground', { type: 'd', data: 'x' }],
    () => {
      card.post({
        type: 'sendToBackground',
        call: 'sendDevtoolEvent',
        name: 'd',
        data: 'x',
      });
    },
  );
  await send(['dispatchNativeModuleEvent', 'm', { b: 2 }], () => {
    card.post({
      type: 'sendToBackground',
      call: 'sendNativeModuleEvent',
      name: 'm',
      data: { b: 2 },
    });
  });
  await send(['dispatchNapiModule', { n: 1 }], () => {
    card.post({ type: 'napiDispatch', data: { n: 1 } });
  });
  await send(['dispatchI18nResource', { hello: 'hi' }], () => {
    card.run(`_I18nResourceTranslation(${JSON.stringify(options)})`);
  });
  await send(['dispatchI18nResource', 'new'], () => {
    card.post({
      type: 'updateI18nResources',
      resources: [{ options, resource: 'new' }],
      options,
    });
  });
  await send(
    ['dispatchCoreContextOnBackground', { type: 't', data: 3 }],
    () => {
      card.run(`lynx.getJSContext().dispatchEvent({ type: 't', data: 3 })`);
    },
  );
  await send(['updateGlobalProps', { theme: 'dark' }], () => {
    card.post({ type: 'updateGlobalProps', id: 1, data: { theme: 'dark' } });
  });
  await send(
    ['updateData', { c: 3, name: 'second' }, { processorName: 'second' }],
    () => {
      card.post({
        type: 'updateData',
        id: 2,
        data: { c: 3 },
        processorName: 'second',
      });
    },
  );
  await eventually(() => sent(card, 'updated').map(({ id }) => id))
    .toEqual([1, 2]);
});

test('an update is answered as failed when the background script throws at it', async () => {
  const card = await running();
  card.background.registerHandler(updateDataEndpoint, () => {
    throw new Error('taken badly');
  });
  card.post({ type: 'updateData', id: 1, data: {}, processorName: undefined });
  await eventually(() => sent(card, 'updated'))
    .toEqual([{ type: 'updated', id: 1, failed: true }]);
  expect(logged()).toEqual(['Error: taken badly']);
});

test('a function of the main-thread script is called in the script, and its change is drawn', async () => {
  const card = await running();
  const call = (name: string, data?: unknown) =>
    card.background.invoke(callLepusMethodEndpoint, [name, data]);
  expect(await call('twice', 20)).toBe(40);
  await eventually(() => card.sizeOf('box')).toEqual([40, 20]);
  await expect(call('twice')).rejects.toBe(undefined);
  expect(logged()).toEqual(['Error: no value']);
  expect(await call('absent')).toBe(undefined);
  expect(logged()).toEqual([
    'Method absent not found on mainThreadGlobalThis',
  ]);
});

test('an event of the background script reaches the script\'s listeners, whose error is the card\'s', async () => {
  const card = await running();
  card.background.invoke(dispatchJSContextOnMainThreadEndpoint, [
    { type: 'message', data: 'hello' },
  ]);
  await eventually(() => card.run('log')).toEqual(['hello']);
  card.run(
    `lynx.getJSContext().addEventListener('bad', () => { throw new Error('heard') })`,
  );
  card.background.invoke(dispatchJSContextOnMainThreadEndpoint, [
    { type: 'bad', data: 1 },
  ]);
  await eventually(() => card.errors).toEqual(['Error: heard']);
});

test('queries are answered in their order from the tree', async () => {
  const card = await running();
  const { background } = card;
  const order: string[] = [];
  const noted = async <T>(name: string, answer: Promise<T>): Promise<T> => {
    const value = await answer;
    order.push(name);
    return value;
  };
  const [rectangle, fields, path, none] = await Promise.all([
    noted(
      'rectangle',
      background.invoke(invokeUIMethodEndpoint, [
        SELECTOR,
        '#box',
        '',
        'boundingClientRect',
        {},
        undefined,
      ]),
    ),
    noted(
      'fields',
      background.invoke(getFieldsEndpoint, [
        SELECTOR,
        '#box',
        '',
        true,
        ['id', 'tag'],
        undefined,
      ]),
    ),
    noted(
      'path',
      background.invoke(getPathInfoEndpoint, [SELECTOR, '#box', '', true]),
    ),
    noted(
      'none',
      background.invoke(getPathInfoEndpoint, [SELECTOR, '#none', '', true]),
    ),
  ]);
  expect(order).toEqual(['rectangle', 'fields', 'path', 'none']);
  expect(rectangle).toMatchObject({ code: 0, data: { id: 'box' } });
  expect(fields).toEqual({
    data: { id: 'box', tag: 'view' },
    status: { code: 0, data: 'success' },
  });
  expect(path).toMatchObject({
    code: 0,
    data: { path: [{ tag: 'view', id: 'box', index: 0 }, { tag: 'page' }] },
  });
  expect(none).toMatchObject({ code: 2 });
});

test('a method of a sound runs on the page, as for the main-thread script', async () => {
  const card = await running();
  card.onMessage = (message) => {
    if (message.type !== 'callMethod') return;
    card.post({
      type: 'methodAnswered',
      id: message.id,
      answer: { code: 0, data: { playing: true } },
    });
  };
  expect(
    await card.background.invoke(invokeUIMethodEndpoint, [
      SELECTOR,
      '#audio',
      '',
      'play',
      { at: 1 },
      undefined,
    ]),
  ).toEqual({ code: 0, data: { playing: true } });
  expect(sent(card, 'callMethod')).toMatchObject([
    { method: 'play', params: '{"at":1}' },
  ]);
});

test('the script changes, animates and selects elements', async () => {
  const card = await running();
  const { background } = card;
  await background.invoke(setNativePropsEndpoint, [
    SELECTOR,
    '#box',
    '',
    true,
    { width: '50px' },
    undefined,
  ]);
  await eventually(() => card.sizeOf('box')).toEqual([50, 20]);

  background.invoke(triggerElementMethodEndpoint, [
    'setProperty',
    '#box',
    { height: '60px' },
  ]);
  await eventually(() => card.sizeOf('box')).toEqual([50, 60]);

  const animate = (endDelay: number) => {
    background.invoke(triggerElementMethodEndpoint, ['animate', '#box', {
      operation: 0,
      id: 'a',
      keyframes: [{ opacity: 0 }, { opacity: 1 }],
      timingOptions: { duration: 100, endDelay, iterationStart: 0.5 },
    }]);
  };
  animate(20);
  await eventually(() => sent(card, 'animate')).toMatchObject([
    { timing: { duration: 100, endDelay: 20, iterationStart: 0.5 } },
  ]);
  animate(Infinity);
  await eventually(() => error.mock.calls.length).toBe(1);
  expect(logged()).toEqual([
    'TypeError: the endDelay of an animation must be finite',
  ]);

  expect(
    await background.invoke(selectComponentEndpoint, [
      'card',
      '#component',
      true,
    ]),
  ).toEqual(['c-1']);
  card.run(
    `__AddEvent(__GetPageElement(), 'bindEvent', 'picked', { type: 'worklet', value: {} });
     globalThis.runWorklet = (_, [event]) => log.push(event.detail)`,
  );
  background.invoke(triggerComponentEventEndpoint, ['picked', {
    componentId: 'c-1',
    eventOption: { bubbles: true },
    eventDetail: { row: 4 },
  }]);
  await eventually(() => card.run('log')).toEqual([{ row: 4 }]);
});

test('an intersection observer is the page\'s, and reports to the background script until it is disconnected', async () => {
  const card = await running();
  card.hear(dispatchIntersectionObserverEventEndpoint);
  const command = (
    ...parameters: typeof intersectionObserverCommandEndpoint._TypeParameters
  ) => {
    card.background.invoke(intersectionObserverCommandEndpoint, parameters);
  };
  command({ type: 'create', observerId: 7, componentId: '', options: {} });
  command({
    type: 'relativeToViewport',
    observerId: 7,
    margins: { top: 10 },
  } as never);
  command({ type: 'observe', observerId: 7, selector: '#box', callbackId: 3 });
  await eventually(() => sent(card, 'observeIntersection').length).toBe(1);
  const [{ observer, target }] = sent(card, 'observeIntersection') as [
    ReturnType<typeof sent<'observeIntersection'>>[0],
  ];
  expect(sent(card, 'createIntersectionObserver')).toMatchObject([
    { observer, root: 'page', margins: ['10px', '0px', '0px', '0px'] },
  ]);
  const rect = { left: 0, right: 30, top: 0, bottom: 20 };
  const report = () => {
    card.post({
      type: 'intersections',
      observer,
      entries: [{
        target,
        isIntersecting: true,
        intersectionRatio: 1,
        rootBounds: rect,
        boundingClientRect: rect,
        intersectionRect: rect,
      }],
    });
  };
  report();
  await eventually(() => card.told).toMatchObject([[
    'dispatchIntersectionObserverEvent',
    7,
    3,
    { intersectionRatio: 1, observerId: 'box', relativeRect: rect },
  ]]);
  command({ type: 'disconnect', observerId: 7 });
  await eventually(() => sent(card, 'dropIntersectionObserver'))
    .toEqual([{ type: 'dropIntersectionObserver', observer }]);
  report();
  await turn();
  await turn();
  expect(card.told).toHaveLength(1);
});

test('what needs the element is asked of the page', async () => {
  const card = await running();
  const { background } = card;
  card.answers = (call, ...args) => {
    switch (call) {
      case 'nativeModulesCall':
        return args;
      case 'napiModulesCall':
        return { data: 'napi' };
      case 'dispatchFetchEvent':
        return { data: { error: 'none' } };
      default:
        return undefined;
    }
  };
  expect(
    await background.invoke(nativeModulesCallEndpoint, ['call', { a: 1 }, 'm']),
  ).toEqual(['call', { a: 1 }, 'm']);
  expect(await background.invoke(napiModulesCallEndpoint, ['call', 1, 'n']))
    .toBe('napi');
  expect(await background.invoke(dispatchFetchEventEndpoint, ['http://a/b']))
    .toEqual({ error: 'none' });
  expect(await background.invoke(requestAnimationFrameEndpoint, []))
    .toBeGreaterThan(performance.timeOrigin);
  card.received.length = 0;
  background.invoke(dispatchLynxViewEventEndpoint, ['custom', { b: 2 }]);
  background.invoke(dispatchDevtoolEventOnMainThreadEndpoint, [
    { type: 'd', data: 1 },
  ]);
  background.invoke(reportErrorEndpoint, [new Error('bts'), undefined, 'r1']);
  background.invoke(reloadEndpoint, []);
  background.invoke(switchExposureServiceEndpoint, [false, true]);
  await eventually(() => sent(card, 'switchExposure'))
    .toEqual([{ type: 'switchExposure', on: false, sendEvent: true }]);
  expect(requests(card)).toEqual([
    ['dispatchViewEvent', 'custom', { b: 2 }],
    ['dispatchViewEvent', 'devtoolMessage', { type: 'd', data: 1 }],
    ['reportError', new Error('bts'), 'r1'],
    ['reload'],
  ]);
});

test('a container is fetched once for both scripts, and a component runs once', async () => {
  const card = await running();
  const { background } = card;
  card.hear(dispatchCoreContextOnBackgroundEndpoint);
  const manifest = { '/app-service.js': 'blob:component' };
  card.answers = (_call, url) => {
    if (url === 'http://page.test/none') throw new Error('offline');
    return {
      sections: bundleSections(
        scriptCard('globalThis.evaluated = (globalThis.evaluated ?? 0) + 1'),
      ),
      manifest,
    };
  };
  expect(await background.invoke(fetchExternalBundleEndpoint, ['/none']))
    .toEqual({ url: '/none', code: -1, errorMsg: 'offline' });
  expect(await background.invoke(fetchExternalBundleEndpoint, ['/lazy']))
    .toEqual({ url: '/lazy', code: 0, errorMsg: '' });
  for (let times = 0; times < 2; times += 1) {
    expect(await background.invoke(queryComponentEndpoint, ['/lazy']))
      .toEqual({ code: 0, detail: { schema: '/lazy' } });
  }
  expect(card.run('evaluated')).toBe(1);
  expect(card.told).toEqual([
    ['updateBTSChunkEndpoint', '/lazy', manifest],
    ...[0, 1].map(() => [
      'dispatchCoreContextOnBackground',
      { type: '__OnDynamicJSSourcePrepared', data: '/lazy' },
    ]),
  ]);
  expect(requests(card)).toEqual([
    ['loadBundle', 'http://page.test/none'],
    ['loadBundle', 'http://page.test/lazy'],
  ]);
});

test('a closed card ends its background script, whose requests of the page are answered until then', async () => {
  const card = await running();
  card.answers = (_call, name) => name;
  let answer: unknown;
  card.background.registerHandler(disposeEndpoint, async () => {
    answer = await card.background.invoke(nativeModulesCallEndpoint, [
      'last',
      1,
      'm',
    ]);
  });
  card.close();
  await eventually(() => card.received.at(-1)?.type).toBe('backgroundEnded');
  expect(answer).toBe('last');
});
