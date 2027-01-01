// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The `LynxViewElement` element against a runtime made for the test, whose
// instance factory records every call.
//
// The element's behaviour is that of web-core's `LynxView.ts`, so each test
// states an observable behaviour of that file. Where the two differ it states
// this package's: rules in `injectStyleRules` are not applied, and a render that
// finds some warns once.
//
// The first three tests build on each other: one view is connected before the
// element is defined and waits for the factory. The rest each have a view of
// their own. The place of the element's rules in the
// cascade, the sheets of its shadow root and a page with both runtimes need a
// browser (`web-core-e2e/tests/web-core-wasm/lynx-view.spec.ts`).

import '../support/jsdom.ts';

import { afterEach, beforeEach, expect, rstest, test } from '@rstest/core';

import type {
  LynxViewInstance,
  LynxViewInstanceInit,
} from '../../ts/client/instance.ts';
import type { LynxViewElement } from '../../ts/client/lynx-view.ts';
import { lynxViewTag } from '../../ts/shared/lynx-view-tag.ts';

// The runtime registers its factory as it is evaluated; here none does.
rstest.mock('../../ts/runtime/index.ts', () => ({}));

const errors = rstest.spyOn(console, 'error').mockImplementation(() => {});
const warnings = rstest.spyOn(console, 'warn').mockImplementation(() => {});

const INJECT_WARNING =
  `[${lynxViewTag}] this runtime does not apply injectStyleRules`;

type Entry = [call: string, ...unknown[]];

let log: Entry[] = [];
const inits: LynxViewInstanceInit[] = [];
/** How long the factory takes to make an instance. */
let factoryMs = 0;

const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** Longer than everything a change of a view starts here takes. */
const settle = (): Promise<void> => wait(40);

function takeLog(): Entry[] {
  const taken = log;
  log = [];
  return taken;
}

async function factory(init: LynxViewInstanceInit): Promise<LynxViewInstance> {
  const { url } = init;
  inits.push(init);
  log.push(['create', url]);
  const page = document.createElement('div');
  page.setAttribute('part', 'page');
  init.shadowRoot.append(page);
  if (factoryMs > 0) await wait(factoryMs);
  const record = (call: string) => (...args: unknown[]): void => {
    log.push([call, ...args]);
  };
  return {
    async updateData(...args) {
      log.push(['updateData', ...args]);
      await wait(10);
      log.push(['updateData resolved']);
    },
    async updateGlobalProps(data) {
      log.push(['updateGlobalProps', data]);
    },
    sendGlobalEvent: record('sendGlobalEvent'),
    sendDevtoolEvent: record('sendDevtoolEvent'),
    sendNativeModuleEvent: record('sendNativeModuleEvent'),
    setMainThreadModules: record('setMainThreadModules'),
    setMouseDragScroll: record('setMouseDragScroll'),
    updateI18nResources: record('updateI18nResources'),
    inspectedCard: undefined,
    async dispose() {
      log.push(['dispose', url, page.hasAttribute('l-disposed')]);
      await wait(5);
      log.push(['disposed', url]);
    },
  };
}

const createView = (): LynxViewElement =>
  document.createElement(lynxViewTag) as LynxViewElement;

/** A connected view that shows `url`, with nothing in the log. */
async function shownView(url: string): Promise<LynxViewElement> {
  const view = createView();
  view.url = url;
  document.body.append(view);
  await settle();
  log = [];
  return view;
}

const early = Object.assign(document.createElement(lynxViewTag), {
  url: 'early.web.bundle',
  globalProps: { g: 1 },
  initData: { d: 1 },
  transformVW: true,
  browserConfig: '{"pixelRatio":2}',
  isProfiling: true,
  lynxGroupScope: 'page',
}) as unknown as LynxViewElement;
document.head.append(document.createElement('style'));
document.body.append(early);

await import('../../ts/client/index.ts');
const { setLynxViewInstanceFactory } = await import(
  '../../ts/client/instance.ts'
);

beforeEach(() => {
  log = [];
});

afterEach(async () => {
  document.body.replaceChildren(
    ...[...document.body.children].filter((view) => view === early),
  );
  await settle();
  errors.mockClear();
  warnings.mockClear();
});

test('the entry defines the element without an error', () => {
  const defined = customElements.get(
    lynxViewTag,
  ) as unknown as typeof LynxViewElement;
  expect(defined.tag).toBe(lynxViewTag);
  expect(defined.lynxViewCount).toBe(0);
  expect(defined.observedAttributes).toEqual([
    'url',
    'src',
    'global-props',
    'init-data',
    'data',
    'browser-config',
    'transform-vw',
    'transform-vh',
    'transform-rem',
    'transform-sp',
    'mouse-drag-scroll',
  ]);
  expect(errors).not.toHaveBeenCalled();
});

test('a second evaluation reports the definition and adds no rules', async () => {
  rstest.resetModules();
  await import('../../ts/client/index.ts');
  expect(errors.mock.calls).toEqual([
    [`[${lynxViewTag}] has already been defined`],
  ]);
  const styles = document.querySelectorAll(
    'style[data-lynx-view-document-style]',
  );
  expect(styles).toHaveLength(1);
  // Ahead of the sheet the page had before.
  expect(document.head.firstElementChild).toBe(styles[0]);
  expect(styles[0]!.textContent).toContain('--rpx-unit: calc(1cqw / 7.5)');
});

test('a view connected before the definition has its properties and waits for the factory', async () => {
  await settle();
  expect(takeLog()).toEqual([]);
  expect(early.shadowRoot?.mode).toBe('open');
  expect(Object.hasOwn(early, 'url')).toBe(false);
  expect(early.url).toBe('early.web.bundle');
  expect(early.globalProps).toEqual({ g: 1 });
  expect(early.initData).toEqual({ d: 1 });
  expect(early.transformVW).toBe(true);
  expect(early.getAttribute('transform-vw')).toBe('');
  expect(early.browserConfig).toEqual({ pixelRatio: 2 });
  expect(early.isProfiling).toBe(true);
  expect(early.getAttribute('is-profiling')).toBe('');
  expect(early.lynxGroupScope).toBe('page');
  expect(early.getAttribute('lynx-group-scope')).toBe('page');

  setLynxViewInstanceFactory(factory);
  await settle();
  expect(takeLog()).toEqual([['create', 'early.web.bundle']]);
  expect(inits.at(-1)).toStrictEqual({
    host: early,
    shadowRoot: early.shadowRoot,
    url: 'early.web.bundle',
    initData: { d: 1 },
    globalProps: { g: 1 },
    lynxGroupId: undefined,
    lynxGroupScope: 'page',
    nativeModulesMap: undefined,
    nativeModulesInitData: undefined,
    napiModulesMap: undefined,
    initI18nResources: [],
    transformVW: true,
    transformVH: false,
    transformREM: false,
    transformSP: false,
    mouseDragScroll: false,
    browserConfig: { pixelRatio: 2 },
    isProfiling: true,
    ssr: false,
  });
  early.remove();
});

const FLAGS = [
  ['transform-vw', 'transformVW'],
  ['transform-vh', 'transformVH'],
  ['transform-rem', 'transformREM'],
  ['transform-sp', 'transformSP'],
  ['mouse-drag-scroll', 'mouseDragScroll'],
  ['is-profiling', 'isProfiling'],
] as const;

test('an attribute sets its property', () => {
  const view = createView();
  view.setAttribute('url', 'u1');
  expect(view.url).toBe('u1');
  view.setAttribute('src', 's1');
  expect([view.src, view.url]).toEqual(['s1', 's1']);
  view.setAttribute('global-props', '{"a":1}');
  expect(view.globalProps).toEqual({ a: 1 });
  view.setAttribute('init-data', '{"b":2}');
  expect(view.initData).toEqual({ b: 2 });
  view.setAttribute('data', '{"c":3}');
  expect([view.data, view.initData]).toEqual([{ c: 3 }, { c: 3 }]);
  view.setAttribute('browser-config', '{"pixelWidth":5}');
  expect(view.browserConfig).toEqual({ pixelWidth: 5 });
  for (const [attribute, property] of FLAGS) {
    view.setAttribute(attribute, '');
    expect(view[property], property).toBe(true);
  }
  view.setAttribute('lynx-group-id', '7');
  expect(view.lynxGroupId).toBe(7);
  view.setAttribute('lynx-group-scope', 'page');
  expect(view.lynxGroupScope).toBe('page');

  view.removeAttribute('global-props');
  expect(view.globalProps).toEqual({});
  view.removeAttribute('init-data');
  expect(view.initData).toEqual({});
  view.removeAttribute('url');
  expect(view.url).toBeUndefined();
  view.removeAttribute('lynx-group-id');
  expect(view.lynxGroupId).toBeUndefined();
  view.removeAttribute('lynx-group-scope');
  expect(view.lynxGroupScope).toBe('document');
});

test('a property sets its attribute', () => {
  const view = createView();
  for (const [attribute, property] of FLAGS) {
    view[property] = true;
    expect(view.getAttribute(attribute), attribute).toBe('');
    view[property] = false;
    expect(view.getAttribute(attribute), attribute).toBeNull();
  }
  view.lynxGroupId = 3;
  expect(view.getAttribute('lynx-group-id')).toBe('3');
  view.lynxGroupId = undefined;
  expect(view.getAttribute('lynx-group-id')).toBeNull();
  view.lynxGroupScope = 'page';
  expect(view.getAttribute('lynx-group-scope')).toBe('page');
  (view as { lynxGroupScope: unknown }).lynxGroupScope = undefined;
  expect(view.getAttribute('lynx-group-scope')).toBeNull();
  view.url = 'no-reflect';
  expect(view.getAttribute('url')).toBeNull();
});

test('an attribute set to "false" is removed', () => {
  const view = createView();
  for (
    const [attribute, property] of [
      ['transform-vw', 'transformVW'],
      ['is-profiling', 'isProfiling'],
    ] as const
  ) {
    view.setAttribute(attribute, '');
    view.setAttribute(attribute, 'false');
    expect(view.hasAttribute(attribute), attribute).toBe(false);
    expect(view[property], property).toBe(false);
  }
  view.setAttribute('title', 'false');
  expect(view.hasAttribute('title')).toBe(false);
});

test('a browser-config that is not JSON is reported and ignored', () => {
  const view = createView();
  view.browserConfig = 'not json';
  expect(view.browserConfig).toBeUndefined();
  expect(errors).toHaveBeenCalledTimes(1);
  expect(errors.mock.calls[0]![0]).toBe('Invalid browser-config');
});

test('what is set in one task is rendered once, with a warning for injectStyleRules', async () => {
  const view = createView();
  const rules = ['.injected { color: red }', '.injected { margin: 1px }'];
  view.injectStyleRules = rules;
  view.nativeModulesMap = { M: '/m.js' };
  view.nativeModulesInitData = { M: { k: 1 } };
  view.napiModulesMap = { N: '/n.js' };
  view.initI18nResources =
    '[{"options":{"locale":"en","channel":"c"},"resource":{"hi":"hello"}}]' as never;
  view.lynxGroupId = 4;
  document.body.append(view);
  view.url = 'a.web.bundle';
  view.url = 'b.web.bundle';
  view.initData = { x: 1 };
  view.globalProps = '{"y":2}';
  await settle();
  expect(takeLog()).toEqual([['create', 'b.web.bundle']]);
  expect(inits.at(-1)).toMatchObject({
    initData: { x: 1 },
    globalProps: { y: 2 },
    nativeModulesMap: { M: '/m.js' },
    nativeModulesInitData: { M: { k: 1 } },
    napiModulesMap: { N: '/n.js' },
    initI18nResources: [{ resource: { hi: 'hello' } }],
    lynxGroupId: 4,
  });
  expect(view.injectStyleRules).toBe(rules);
  expect(warnings.mock.calls).toEqual([[INJECT_WARNING]]);

  view.url = 'c.web.bundle';
  await settle();
  expect(warnings.mock.calls).toEqual([[INJECT_WARNING], [INJECT_WARNING]]);
});

test('the methods call the instance', async () => {
  const view = await shownView('a.web.bundle');
  const options = { locale: 'fr', channel: 'c' };
  view.updateData({ z: 1 }, 'proc', () => {
    log.push(['callback']);
  });
  view.updateGlobalProps({ g: 2 });
  view.setAttribute('global-props', '{"g":3}');
  view.sendGlobalEvent('evt', [1, 'two']);
  view.sendDevtoolEvent('type', 'payload');
  view.sendNativeModuleEvent('M', { k: 2 });
  view.updateI18nResources([{ options, resource: {} }] as never, options);
  view.data = '{"w":5}';
  await settle();
  expect(takeLog()).toEqual([
    ['updateData', { z: 1 }, 'proc'],
    ['updateGlobalProps', { g: 2 }],
    ['updateGlobalProps', { g: 3 }],
    ['sendGlobalEvent', 'evt', [1, 'two']],
    ['sendDevtoolEvent', 'type', 'payload'],
    ['sendNativeModuleEvent', 'M', { k: 2 }],
    ['updateI18nResources', [{ options, resource: {} }], options],
    ['updateData', { w: 5 }, undefined],
    ['updateData resolved'],
    ['callback'],
    ['updateData resolved'],
  ]);
  expect(view.initData).toEqual({ w: 5 });
  expect(view.globalProps).toEqual({ g: 3 });
});

test('a new url disposes of the instance before it makes the next', async () => {
  const view = await shownView('a.web.bundle');
  view.url = 'b.web.bundle';
  await settle();
  expect(takeLog()).toEqual([
    ['dispose', 'a.web.bundle', true],
    ['disposed', 'a.web.bundle'],
    ['create', 'b.web.bundle'],
  ]);
  expect(view.shadowRoot!.querySelectorAll('[part="page"]')).toHaveLength(1);
});

test('a disconnected view is disposed of, and connected again it renders', async () => {
  const view = await shownView('a.web.bundle');
  view.remove();
  await settle();
  expect(takeLog()).toEqual([
    ['dispose', 'a.web.bundle', true],
    ['disposed', 'a.web.bundle'],
  ]);
  expect(view.shadowRoot!.childNodes).toHaveLength(0);
  view.sendGlobalEvent('after', []);
  expect(takeLog()).toEqual([]);
  document.body.append(view);
  await settle();
  expect(takeLog()).toEqual([['create', 'a.web.bundle']]);
});

test('reload() removes ssr, tells the inspector of the end of the card and renders', async () => {
  const view = await shownView('a.web.bundle');
  view.inspector = {
    reset: (notify: boolean) => {
      log.push(['reset', notify]);
    },
  } as NonNullable<LynxViewElement['inspector']>;
  view.setAttribute('ssr', '');
  view.reload();
  expect(view.hasAttribute('ssr')).toBe(false);
  await settle();
  expect(takeLog()).toEqual([
    ['dispose', 'a.web.bundle', true],
    ['disposed', 'a.web.bundle'],
    ['reset', false],
    ['create', 'a.web.bundle'],
  ]);
});

test('the first render reports ssr to the factory and removes it', async () => {
  const view = createView();
  view.setAttribute('ssr', '');
  view.url = 'ssr.web.bundle';
  document.body.append(view);
  await settle();
  expect(takeLog()).toEqual([['create', 'ssr.web.bundle']]);
  expect(inits.at(-1)!.ssr).toBe(true);
  expect(view.hasAttribute('ssr')).toBe(false);
});

test('an instance made after the view was disconnected is disposed of', async () => {
  factoryMs = 30;
  try {
    const view = createView();
    view.url = 'late.web.bundle';
    document.body.append(view);
    await wait(10);
    view.remove();
    await wait(60);
  } finally {
    factoryMs = 0;
  }
  expect(takeLog()).toEqual([
    ['create', 'late.web.bundle'],
    ['dispose', 'late.web.bundle', true],
    ['disposed', 'late.web.bundle'],
  ]);
});

test('native module calls made before there is a handler are answered by it', async () => {
  const view = createView();
  const first = view.onNativeModulesCall!('m1', { a: 1 }, 'Mod');
  const second = view.onNativeModulesCall!('m2', { a: 2 }, 'Mod');
  view.onNativeModulesCall = (name, data, moduleName) =>
    `${name}:${moduleName}:${(data as { a: number }).a}`;
  expect([
    await first,
    await second,
    view.onNativeModulesCall('m3', { a: 3 }, 'X'),
  ]).toEqual(['m1:Mod:1', 'm2:Mod:2', 'm3:X:3']);
});

test('a url set and cleared in one task leaves the view able to render', async () => {
  const view = createView();
  document.body.append(view);
  view.url = 'cleared.web.bundle';
  view.url = undefined as never;
  await settle();
  expect(takeLog()).toEqual([]);
  view.url = 'again.web.bundle';
  await settle();
  expect(takeLog()).toEqual([['create', 'again.web.bundle']]);
});

test('a factory that throws fires one error event and leaves the view able to render', async () => {
  const view = createView();
  const details: unknown[] = [];
  view.addEventListener('error', (event) => {
    details.push((event as CustomEvent).detail);
  });
  document.body.append(view);
  const thrown = new TypeError('no instance');
  setLynxViewInstanceFactory(() => {
    throw thrown;
  });
  try {
    view.url = 'failing.web.bundle';
    await settle();
  } finally {
    setLynxViewInstanceFactory(factory);
  }
  expect(details).toEqual([{
    sourceMap: { offset: { line: 2, col: 0 } },
    error: thrown,
    release: '',
    fileName: '',
  }]);
  expect((details[0] as { error: unknown }).error).toBe(thrown);
  view.url = 'after.web.bundle';
  await settle();
  expect(takeLog()).toEqual([['create', 'after.web.bundle']]);
  expect(details).toHaveLength(1);
});
