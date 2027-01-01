// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The background script of a card in the browser: its Worker, what it and the
// main-thread script tell each other, what it asks the page for, and the cards
// that share one Worker. What the engine's Worker does with each message is tested
// in Node (`tests/engine-worker/background-thread.test.ts` of `web-core-wasm`),
// and `reactlynx.spec.ts` and `lynx-group-scope.spec.ts` have what a card draws of
// it. So a test here is of what passes through the Workers and the page: on which
// channel, in which order, and how often.
//
// The card is `web-core-wasm-background`, in whose script a spec evaluates as the
// card's own code does.

import type { Locator, Page, Worker } from '@playwright/test';
import type { LynxViewElement } from '@lynx-js/web-core/client';

import { test as base } from './support/engine-tap.js';
import {
  BACKGROUND_CARD,
  backgroundWith,
  backgroundWorkers,
  messageCount,
  messagesSince,
  turnOfEngine,
} from './support/background-card.js';
import { expect } from './support/expect.js';
import { desktop } from './support/input.js';
import { openRuntimePage } from './support/runtime-page.js';
import { addView } from './support/view.js';

const STYLE = 'display: block; width: 300px; height: 200px';

/** Waits until the effect of the background script is drawn. */
const ran = (view: Locator): Promise<void> =>
  expect(view.locator('#target')).toHaveCSS('width', '70px');

interface Shown {
  view: Locator;
  background: Worker;
}

/** A page with the card in `#view`. */
const test = base.extend<{ shown: Shown }>({
  shown: async ({ page, engine: _ }, use) => {
    await openRuntimePage(page);
    const view = await addView(page, 'view', BACKGROUND_CARD, STYLE);
    const background = await backgroundWith(page, 'backgroundCards');
    await ran(view);
    await use({ view, background });
  },
});

test.use(desktop);

test('runs in a Worker of its own, which needs no isolation and ends with the view', async ({ page, shown: { view, background }, engine }) => {
  expect(
    await background.evaluate(() => [
      crossOriginIsolated,
      typeof SharedArrayBuffer,
    ]),
  ).toEqual([false, 'undefined']);
  await view.evaluate((element) => {
    element.remove();
  });
  await expect.poll(() => backgroundWorkers(page)).toEqual([]);
  await engine.end();
});

test('an event each way, a call and a query are on no channel of the page', async ({ page, engine, shown: { view, background } }) => {
  await engine.run(
    `void (() => {
      globalThis.twice = (value) => value * 2
      globalThis.answered = []
      lynx.getJSContext().addEventListener('answer', ({ data }) => answered.push(data))
    })()`,
    view,
  );
  const before = await messageCount(view);
  await engine.run(
    `lynx.getJSContext().dispatchEvent({ type: 'ask', data: 'main' })`,
    view,
  );
  await expect.poll(() => engine.run('answered', view)).toEqual(['main']);
  expect(await background.evaluate(() => backgroundCards['view']!.heard))
    .toEqual([['ask', 'main']]);
  expect(
    await background.evaluate(() =>
      new Promise((resolve) => {
        const { lynx } = backgroundCards['view']!;
        lynx.getNativeApp().callLepusMethod('twice', 20, resolve);
      })
    ),
  ).toBe(40);
  expect(
    await background.evaluate(() =>
      new Promise((resolve) => {
        backgroundCards['view']!.lynx.createSelectorQuery().select('#target')
          .fields({ id: true }, resolve).exec();
      })
    ),
  ).toEqual({ id: 'target' });
  await turnOfEngine(page, engine, view);
  expect(await messagesSince(view, before)).toEqual({ sent: [], received: [] });
});

test('queries are answered in their order, whether or not they find a node', async ({ shown: { background } }) => {
  const selectors = ['#target', '#nothing', '#target', '#none'];
  const answers = await background.evaluate(
    (selectors) =>
      new Promise<string[]>((resolve) => {
        const answers: string[] = [];
        for (const selector of selectors) {
          const answered = (how: string) => () => {
            if (answers.push(`${how} ${selector}`) === selectors.length) {
              resolve(answers);
            }
          };
          backgroundCards['view']!.lynx.createSelectorQuery().select(selector)
            .invoke({
              method: 'boundingClientRect',
              success: answered('found'),
              fail: answered('no'),
            }).exec();
        }
      }),
    selectors,
  );
  expect(answers)
    .toEqual(['found #target', 'no #nothing', 'found #target', 'no #none']);
});

test('a call of a native module is one request of the page and its answer', async ({ page, engine, shown: { view, background } }) => {
  await view.evaluate((element) => {
    (element as LynxViewElement).onNativeModulesCall = (name, data, module) =>
      Promise.resolve([name, data, module]) as never;
  });
  const before = await messageCount(view);
  expect(
    await background.evaluate(() =>
      new Promise((resolve) => {
        backgroundCards['view']!.NativeModules.bridge
          .call('ask', { a: 1 }, resolve);
      })
    ),
  ).toEqual(['ask', { a: 1 }, 'bridge']);
  await turnOfEngine(page, engine, view);
  expect(await messagesSince(view, before))
    .toEqual({ sent: ['pageAnswer'], received: ['pageRequest'] });
});

test('global events and global properties come in the order the page sent them', async ({ engine, shown: { view, background } }) => {
  await view.evaluate((element) => {
    const view = element as LynxViewElement;
    const props = (step: number) => view.updateGlobalProps({ step } as never);
    props(1);
    view.sendGlobalEvent('step', [2]);
    props(3);
    view.sendGlobalEvent('step', [4]);
  });
  await expect.poll(() =>
    background.evaluate(() => backgroundCards['view']!.heard)
  ).toEqual([['props', 1], ['step', 2], ['props', 3], ['step', 4]]);
  await view.evaluate((element) =>
    (element as LynxViewElement).updateGlobalProps({ more: true } as never)
  );
  // Both scripts have the properties of every update.
  const props = { step: 3, more: true };
  await expect.poll(() => engine.run('lynx.__globalProps', view))
    .toEqual(props);
  await expect.poll(() =>
    background.evaluate(() => backgroundCards['view']!.lynx.__globalProps)
  ).toEqual(props);
});

test('a bundle both scripts ask for is fetched once, by the page', async ({ page, engine, shown: { view, background } }) => {
  const lazy = '/dist/basic-pink-rect.web.bundle';
  const requests: string[] = [];
  page.on('request', (request) => {
    requests.push(new URL(request.url()).pathname);
  });
  const before = await messageCount(view);
  const [main, other] = await Promise.all([
    engine.run<{ code: number }>(
      `new Promise((resolve) => { lynx.fetchBundle('${lazy}').then(resolve) })`,
      view,
    ),
    background.evaluate(
      (lazy) => backgroundCards['view']!.lynx.fetchBundle(lazy),
      lazy,
    ),
  ]);
  expect([main.code, other.code]).toEqual([0, 0]);
  expect(requests).toEqual([lazy]);
  expect(
    (await messagesSince(view, before)).received
      .filter((type) => type === 'pageRequest'),
  ).toHaveLength(1);
});

test('a bundle that is missing has its reason, and the card itself needs no request', async ({ page, shown: { view, background } }) => {
  await view.evaluate((element) => {
    Object.assign(globalThis, { fetched: [] });
    element.addEventListener('fetch', (event) => {
      const { request } = event as Event & { request: Request };
      (globalThis as unknown as { fetched: string[] }).fetched
        .push(new URL(request.url).pathname);
    });
  });
  const fetchBundle = (url: string) =>
    background.evaluate(
      (url) => backgroundCards['view']!.lynx.fetchBundle(url),
      url,
    );
  expect(await fetchBundle('/dist/none.web.bundle')).toEqual({
    url: '/dist/none.web.bundle',
    code: -1,
    errorMsg: expect.stringMatching(
      /Failed to fetch template: Not Found$/,
    ),
  });
  expect((await fetchBundle(BACKGROUND_CARD)).code).toBe(0);
  expect(
    await page.evaluate(() =>
      (globalThis as unknown as { fetched: string[] }).fetched
    ),
  ).toEqual(['/dist/none.web.bundle']);
});

test('a script outside every bundle is answered by the fetch event or by the network', async ({ page, shown: { view, background } }) => {
  const script = 'module.exports = { answer: 42, navigator: typeof navigator }';
  await page.route(
    '**/scripts/*.js',
    (route) =>
      route.request().url().endsWith('/served.js')
        ? route.fulfill({ contentType: 'text/javascript', body: script })
        : route.fulfill({ status: 404 }),
  );
  await view.evaluate((element, script) => {
    element.addEventListener('fetch', (event) => {
      const { request } = event as Event & { request: Request };
      if (request.url.endsWith('/responded.js')) {
        (event as Event & { respondWith: (answer: Response) => void })
          .respondWith(new Response(script));
      }
    });
  }, script);
  const load = (name: string) =>
    background.evaluate(
      (url) =>
        new Promise((resolve) => {
          backgroundCards['view']!.lynx.requireModuleAsync(
            url,
            (error, value) => resolve(error ? error.message : value),
          );
        }),
      new URL(`/scripts/${name}.js`, page.url()).href,
    );
  // It runs without the names of the Worker, as the scripts of a card do.
  const loaded = { answer: 42, navigator: 'undefined' };
  expect(await load('served')).toEqual(loaded);
  expect(await load('responded')).toEqual(loaded);
  expect(await load('none')).toMatch(
    /^Failed to load .*\/scripts\/none\.js, status: 404$/,
  );
});

test('the sockets of the Worker are the browser\'s own', async ({ shown: { background } }) => {
  expect(
    await background.evaluate(() =>
      [WebSocket, EventSource].map((type) =>
        Function.prototype.toString.call(type).includes('[native code]')
      )
    ),
  ).toEqual([true, true]);
});

test('the background script hears of each translation the main-thread script finds', async ({ page, engine, shown: { view, background } }) => {
  await view.evaluate((element) => {
    const view = element as LynxViewElement;
    Object.assign(globalThis, {
      i18n: (locale: string, text: string) => ({
        options: { locale, channel: '1', fallback_url: '' },
        resource: { text },
      }),
      missed: [],
    });
    const { i18n, missed } = globalThis as unknown as {
      i18n: (locale: string, text: string) => never;
      missed: unknown[];
    };
    view.addEventListener('i18nResourceMissed', (event) => {
      missed.push((event as CustomEvent).detail);
    });
    view.updateI18nResources(
      [i18n('en', 'hello')],
      { locale: 'none' } as never,
    );
  });
  const translation = (locale: string) =>
    engine.run(
      `_I18nResourceTranslation({ locale: '${locale}', channel: '1', fallback_url: '' })`,
      view,
    );
  await expect.poll(() => translation('en')).toEqual({ text: 'hello' });
  await expect.poll(() =>
    background.evaluate(() => backgroundCards['view']!.heard.at(-1))
  ).toEqual(['i18n', { text: 'hello' }]);
  await background.evaluate(() => {
    backgroundCards['view']!.heard.length = 0;
  });
  // The page is asked for one it has not given.
  expect(await translation('fr')).toBeUndefined();
  await expect.poll(() =>
    page.evaluate(() => (globalThis as unknown as { missed: unknown[] }).missed)
  ).toContainEqual({ locale: 'fr', channel: '1', fallback_url: '' });
  await view.evaluate((element) => {
    const { i18n } = globalThis as unknown as {
      i18n: (locale: string, text: string) => { options: never };
    };
    (element as LynxViewElement).updateI18nResources(
      [i18n('de', 'hallo'), i18n('fr', 'bonjour')] as never,
      i18n('fr', '').options,
    );
  });
  await expect.poll(() =>
    background.evaluate(() => backgroundCards['view']!.heard)
  ).toEqual([['i18n', { text: 'bonjour' }]]);
  expect(await translation('de')).toEqual({ text: 'hallo' });
});

test('a devtool message of the card is an event of the view that leaves its parents', async ({ page }) => {
  await openRuntimePage(page);
  const view = await addView(
    page,
    'view',
    '/dist/api-devtool-event.web.bundle',
    STYLE,
  );
  await expect(view.locator('#target')).toHaveText('ready');
  const heard = await view.evaluate((element) =>
    new Promise((resolve) => {
      // On the document, which a bubbling event comes to.
      document.addEventListener('devtoolMessage', (event) => {
        const { detail, bubbles, composed } = event as CustomEvent;
        resolve({ detail, bubbles, composed });
      }, { once: true });
      (element as LynxViewElement).sendDevtoolEvent('eventname', 'sent');
    })
  );
  expect(heard).toEqual({
    detail: { type: 'PreactDevtools', data: 'sent' },
    bubbles: true,
    composed: true,
  });
  await expect(view.locator('#target')).toHaveText('sent');
});

interface Probe {
  modules: object;
  call: (name: string) => Promise<unknown>;
  initData: { when: Date };
  events: unknown[];
}
interface Echo {
  call: (name: string, data: unknown) => Promise<{ buffer: ArrayBuffer }>;
  heard: Promise<unknown>;
}

test('the modules of the page are made in the Worker and call back into the page', async ({ page }) => {
  await openRuntimePage(page);
  await page.evaluate(([url, style]) => {
    const module = (text: string) =>
      URL.createObjectURL(new Blob([text], { type: 'text/javascript' }));
    const view = document.createElement(lynxViewTag) as LynxViewElement;
    view.id = 'view';
    view.style.cssText = style;
    view.nativeModulesMap = {
      Probe: module(
        `export default (modules, call, context) => {
          globalThis.probe = { modules, call, initData: context.initData, events: [] }
          context.setEventHandler((data) => probe.events.push(data))
        }`,
      ),
    };
    view.nativeModulesInitData = { Probe: { when: new Date(0) } } as never;
    view.onNativeModulesCall = ((name: string) => {
      throw new Error(`the page fails at ${name}`);
    }) as never;
    view.napiModulesMap = {
      echo: module(
        `export default (modules, call, listen) => ({ call, heard: new Promise(listen) })`,
      ),
    };
    view.onNapiModulesCall = ((
      method: string,
      data: unknown,
      moduleName: string,
      element: unknown,
      dispatch: (data: unknown) => void,
    ) => {
      setTimeout(() => dispatch('dispatched'));
      const buffer = new ArrayBuffer(4);
      return {
        data: { method, data, moduleName, own: element === view, buffer },
        transfer: [buffer],
      };
    }) as never;
    // Once the view has an instance, and before its modules are loaded.
    view.addEventListener('fetch', () => {
      setTimeout(() => {
        view.sendNativeModuleEvent('Probe', 'early');
      });
    }, { once: true });
    view.url = url;
    document.body.append(view);
  }, [BACKGROUND_CARD, STYLE] as const);
  const view = page.locator('#view');
  const background = await backgroundWith(page, 'backgroundCards');
  await ran(view);
  await view.evaluate((element) => {
    (element as LynxViewElement)
      .sendNativeModuleEvent('Probe', { late: true });
  });
  const events = () =>
    background.evaluate(() =>
      (globalThis as unknown as { probe: Probe }).probe.events
    );
  await expect.poll(events).toEqual(['early', { late: true }]);
  expect(
    await background.evaluate(async () => {
      const { probe } = globalThis as unknown as { probe: Probe };
      return {
        modules: Object.keys(probe.modules).toSorted(),
        // A structured clone.
        date: probe.initData.when instanceof Date,
        failed: await probe.call('fail').then(
          () => 'answered',
          (reason: unknown) => `rejected with ${String(reason)}`,
        ),
      };
    }),
  ).toEqual({
    modules: [
      'IntersectionObserverModule',
      'LynxExposureModule',
      'Probe',
      'bridge',
    ],
    date: true,
    failed: 'rejected with undefined',
  });
  expect(
    await background.evaluate(async () => {
      const [name] = Object.keys(globalThis)
        .filter((key) => key.startsWith('napiLoaderOnRT'));
      const loader = (globalThis as unknown as Record<
        string,
        { load: (name: string) => Echo }
      >)[name!]!;
      const echo = loader.load('echo');
      const { buffer, ...rest } = await echo.call('hello', { a: 1 });
      return { ...rest, bytes: buffer.byteLength, heard: await echo.heard };
    }),
  ).toEqual({
    method: 'hello',
    data: { a: 1 },
    moduleName: 'echo',
    own: true,
    bytes: 4,
    heard: 'dispatched',
  });
});

/** Adds the card as the view `#name` of a group of this page. */
async function addToGroup(
  page: Page,
  name: string,
  scope?: 'page',
): Promise<Locator> {
  await page.evaluate(([name, url, style, scope]) => {
    const view = document.createElement(lynxViewTag) as LynxViewElement;
    view.id = name;
    view.style.cssText = style;
    view.globalProps = { name } as never;
    view.lynxGroupId = 7;
    if (scope !== undefined) view.lynxGroupScope = scope;
    view.url = url;
    document.body.append(view);
  }, [name, BACKGROUND_CARD, STYLE, scope] as const);
  const view = page.locator(`#${name}`);
  await ran(view);
  return view;
}

test.describe('two cards of one group', () => {
  const grouped = test.extend<
    { group: { one: Locator; two: Locator; background: Worker } }
  >({
    group: async ({ page, engine: _ }, use) => {
      await openRuntimePage(page);
      const one = await addToGroup(page, 'one');
      const two = await addToGroup(page, 'two');
      const background = await backgroundWith(page, 'backgroundCards');
      await use({ one, two, background });
    },
  });

  const loaders = (background: Worker) =>
    background.evaluate(() =>
      Object.keys(globalThis).filter((key) => key.startsWith('napiLoaderOnRT'))
        .toSorted()
    );

  grouped(
    'have one Worker and one store of shared data, and a `lynx` each',
    async ({ group: { background } }) => {
      expect(
        await background.evaluate(() => {
          const [one, two] = [backgroundCards['one']!, backgroundCards['two']!];
          const heard: string[] = [];
          for (const [name, { lynx }] of Object.entries({ one, two })) {
            lynx.registerSharedDataObserver((change) => {
              heard.push(`${name} ${Object.keys(change).join()}`);
            });
          }
          const value = { shared: true };
          one.lynx.setSharedData('value', value);
          return {
            apart: one.lynx.getApp() !== two.lynx.getApp()
              && one.lynx.getCoreContext() !== two.lynx.getCoreContext(),
            ids: [one, two].map(({ lynx }) => lynx.getNativeApp().id),
            same: two.lynx.getSharedData('value') === value,
            heard,
            console: (globalThis as unknown as { nativeConsole: unknown })
              .nativeConsole === console,
          };
        }),
      ).toEqual({
        apart: true,
        ids: ['0', '1'],
        same: true,
        heard: ['one value', 'two value'],
        console: true,
      });
      expect(await loaders(background))
        .toEqual(['napiLoaderOnRT0', 'napiLoaderOnRT1']);
    },
  );

  grouped(
    'have the errors they report, and not those nothing catches',
    async ({ page, group: { background } }) => {
      await page.evaluate(() => {
        Object.assign(globalThis, { groupErrors: [] });
        for (const id of ['one', 'two']) {
          document.getElementById(id)!.addEventListener('error', (event) => {
            (globalThis as unknown as { groupErrors: string[] }).groupErrors
              .push(
                `${id}: ${(event as unknown as CustomEvent<{ error: Error }>)
                  .detail.error
                  .message
                  .split('\n')[0]!}`,
              );
          });
        }
      });
      await background.evaluate(() => {
        Object.assign(globalThis, { uncaught: [] });
        const { uncaught } = globalThis as unknown as { uncaught: string[] };
        addEventListener('error', ({ error }) => {
          uncaught.push((error as Error).message);
        });
        addEventListener('unhandledrejection', ({ reason }) => {
          uncaught.push((reason as Error).message);
        });
      });
      await background.evaluate(() => {
        const [one, two] = [backgroundCards['one']!, backgroundCards['two']!];
        const fail = (text: string) => () => {
          throw new Error(text);
        };
        one.setTimeout.call(undefined, fail('timer'), 0);
        two.lynx.queueMicrotask(fail('microtask'));
        two.requestAnimationFrame.call(undefined, fail('frame'));
        void Promise.reject(new Error('nobody'));
      });
      await expect.poll(async () =>
        (await background.evaluate(() =>
          (globalThis as unknown as { uncaught: string[] }).uncaught
        )).toSorted()
      ).toEqual(['frame', 'microtask', 'nobody', 'timer']);
      // It is reported after the others, so what they told the page is there too.
      await background.evaluate(() => {
        backgroundCards['two']!.lynx.reportError(new Error('reported'));
      });
      await expect.poll(() =>
        page.evaluate(() =>
          (globalThis as unknown as { groupErrors: string[] }).groupErrors
        )
      ).toEqual(['two: Error: reported']);
      await page.evaluate(() => {
        globalThis.viewErrors = [];
      });
    },
  );

  // web-core ends neither the timers nor the observers of a card that is over.
  grouped(
    'go on without each other, as does what the first has started',
    async ({ page, engine, group: { one, background } }) => {
      await background.evaluate(() => {
        const ticks = { one: 0, two: 0 };
        const heard: string[] = [];
        Object.assign(globalThis, { ticks, heard });
        for (const name of ['one', 'two'] as const) {
          const { lynx, setInterval } = backgroundCards[name]!;
          setInterval.call(undefined, () => {
            ticks[name] += 1;
          }, 5);
          lynx.registerSharedDataObserver(() => heard.push(name));
        }
      });
      await one.evaluate((view) => {
        view.remove();
      });
      await expect.poll(() => loaders(background)).toEqual(['napiLoaderOnRT1']);
      const ticks = () =>
        background.evaluate(() => ({
          ...(globalThis as unknown as { ticks: { one: number; two: number } })
            .ticks,
        }));
      const before = await ticks();
      await expect.poll(async () => {
        const now = await ticks();
        return [now.one > before.one, now.two > before.two];
      }).toEqual([true, true]);
      // Nor is a new timer of the first refused.
      expect(
        await background.evaluate(() =>
          new Promise((resolve) => {
            backgroundCards['one']!.setTimeout
              .call(undefined, () => resolve('ran'), 0);
          })
        ),
      ).toBe('ran');
      expect(
        await background.evaluate(() => {
          const { lynx } = backgroundCards['two']!;
          lynx.setSharedData('value', 2);
          return [
            lynx.getSharedData('value'),
            (globalThis as unknown as { heard: string[] }).heard,
          ];
        }),
      ).toEqual([2, ['one', 'two']]);
      await engine.end();
      await expect.poll(() => backgroundWorkers(page)).toEqual([]);
    },
  );
});

// A frame without a storage partition in common with the page's window has no
// Worker of that window, and its group is then in a `SharedWorker`.
for (
  const { what, credentialless, own } of [
    { what: 'a Worker', credentialless: false, own: 'function' },
    { what: 'a SharedWorker', credentialless: true, own: 'undefined' },
  ]
) {
  test(`an animation frame in ${what} has the time of its clock and is not asked of the page`, async ({ page, engine }) => {
    await page.addInitScript((credentialless) => {
      Object.defineProperty(window, 'credentialless', {
        value: credentialless,
      });
    }, credentialless);
    await openRuntimePage(page);
    const view = await addToGroup(page, 'view', 'page');
    expect(backgroundWorkers(page)).toHaveLength(credentialless ? 0 : 1);
    await engine.run(
      `void (() => {
        globalThis.answered = []
        lynx.getJSContext().addEventListener('answer', ({ data }) => answered.push(data))
      })()`,
      view,
    );
    const before = await messageCount(view);
    await engine.run(
      `lynx.getJSContext().dispatchEvent({ type: 'frame' })`,
      view,
    );
    const answered = () =>
      engine.run<{ own: string; late: number }[]>('answered', view);
    await expect.poll(async () => (await answered()).length).toBe(1);
    const [frame] = await answered();
    expect(frame!.own).toBe(own);
    // The clocks of the two Workers differ by the time between their starts.
    expect(Math.abs(frame!.late)).toBeLessThan(1000);
    await turnOfEngine(page, engine, view);
    expect(await messagesSince(view, before))
      .toEqual({ sent: [], received: [] });
    await engine.end();
  });
}
