// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The engine's Worker of `web-core-wasm` with the page and the browser around it:
// one Worker and one WebAssembly instance for every view, the error events of a
// view, a view removed at any point of its start, and pages and Workers with a
// Content-Security-Policy. What the program does for a card without any of these
// is tested in Node (`tests/engine-worker/` of that package).
//
// Most views show ReactLynx cards, and `engine.run` evaluates in the scope of one.
// Two cards are Lynx XML. One has a main-thread script that does not parse, which
// no compiler writes. The other (`START_NAMES`) is about the first line of a
// script, before which a ReactLynx card has run its framework.

import type { Page } from '@playwright/test';
import type { LynxViewElement } from '@lynx-js/web-core/client';

import {
  AT_START,
  START_NAMES,
} from '../../../web-core-wasm/tests/support/start-names.ts';
import { expect, test as base } from '../../fixtures.js';
import { collectingBrowser } from './support/browser.js';
import { ENGINE_WORKER } from './support/client-files.js';
import { type EngineTap, test } from './support/engine-tap.js';
import { desktop } from './support/input.js';
import { openRuntimePage } from './support/runtime-page.js';
import { addView, drawn } from './support/view.js';

const CARD = '/dist/web-core-wasm-page.web.bundle';
const STYLE = 'display: block; width: 300px; height: 200px';

/** An `error` event of a view: its `id`, the error, and the file the event names. */
type ViewError = [id: string, error: string, fileName: string];

declare global {
  /** The `error` events of the page's views since `keepErrors`. */
  // eslint-disable-next-line no-var
  var errorsKept: ViewError[];
}

const keepErrors = (page: Page) =>
  page.evaluate(() => {
    globalThis.errorsKept = [];
    document.addEventListener('error', (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      const { error, fileName } = event.detail;
      errorsKept.push([(event.target as Element).id, String(error), fileName]);
    }, true);
  });

/** Waits for the first report, as long as the test may take: a view may still have to start. */
const reported = (page: Page) =>
  page.waitForFunction(() => errorsKept.length > 0);

/** That the views have reported `expected` and nothing more, which the fixture then allows. */
async function expectErrors(page: Page, expected: unknown[]): Promise<void> {
  await reported(page);
  await expect.poll(() => page.evaluate(() => errorsKept)).toEqual(expected);
  await page.evaluate(() => {
    globalThis.viewErrors = [];
  });
}

const show = async (page: Page, id: string, url = CARD) => {
  const view = await addView(page, id, url, STYLE);
  await drawn(view);
  return view;
};

const engineWorkers = (page: Page) =>
  page.workers().filter((worker) => ENGINE_WORKER.test(worker.url()));

/** Serves a main-thread script as the card `/<name>.lynxml`. */
const serveScript = (page: Page, name: string, script: string) =>
  page.route(`**/${name}.lynxml`, (route) =>
    route.fulfill({
      contentType: 'text/plain; charset=utf-8',
      body:
        `<lynx engine-version="4.2"><script thread="main">${script}</script></lynx>`,
    }));

test.use(desktop);

test('views made in one task share a Worker and an instance, and each goes on without the others', async ({ page, engine }) => {
  await openRuntimePage(page);
  await page.evaluate(([url, style]) => {
    for (const id of ['one', 'two', 'three']) {
      const view = document.createElement(lynxViewTag) as LynxViewElement;
      view.id = id;
      view.style.cssText = style;
      view.url = url;
      document.body.append(view);
    }
  }, [CARD, STYLE] as const);
  const [one, two, three] = ['one', 'two', 'three'].map((id) =>
    page.locator(`#${id}`)
  );
  for (const view of [one!, two!, three!]) {
    await drawn(view);
    await expect(view.locator('[l-run], [l-loose]')).not.toHaveCount(0);
  }
  await expect(page.locator('iframe')).toHaveCount(0);
  expect(engineWorkers(page)).toHaveLength(1);
  const made = await engine.worker.evaluate(() => ({
    instances: tap.instances.length,
    engines: tap.engines.map(({ instance }) => instance),
    pointers: new Set(tap.engines.map(({ pointer }) => pointer)).size,
  }));
  expect(made).toEqual({ instances: 1, engines: [0, 0, 0], pointers: 3 });

  await two!.evaluate((view) => {
    view.remove();
  });
  await expect.poll(() =>
    engine.worker.evaluate(() => tap.engines.map(({ freed }) => freed))
  ).toContain(1);
  await engine.run(
    `(__AddInlineStyle(__GetPageElement(), 'background-color', 'rgb(1, 2, 3)'), __FlushElementTree(), void 0)`,
    three!,
  );
  await expect(three!.locator('[part="page"]'))
    .toHaveCSS('background-color', 'rgb(1, 2, 3)');

  await engine.end();
  // The last message of each card is its end.
  expect(
    await page.evaluate(() => engineCards.map(({ sent }) => sent.at(-1)!.type)),
  ).toEqual(['close', 'close', 'close']);
});

test('a card fetches relative to the base URL its document had as it started', async ({ page, engine }) => {
  await page.route(
    '**/modules/*.js',
    (route) => route.fulfill({ contentType: 'text/javascript', body: '' }),
  );
  await openRuntimePage(page);
  // It is neither the page's own URL nor the Worker's.
  await page.evaluate(() => {
    const base = document.createElement('base');
    base.href = '/modules/';
    document.head.append(base);
  });
  const view = await show(page, 'view');
  await page.evaluate(() => {
    document.querySelector('base')!.remove();
  });
  const fetched = await engine.run(
    `Promise.all([
      fetch('device.js'),
      (0, globalThis.fetch)(new URL('bare.js', new URL('/modules/', __Card__))),
      fetch(new Request(new URL('/modules/state.js', __Card__), { method: 'HEAD' })),
      fetch('bare.js', { method: 'HEAD' }),
    ]).then((responses) => responses.map(({ url, ok }) => [new URL(url).pathname, ok]))`,
    view,
  );
  expect(fetched).toEqual([
    ['/modules/device.js', true],
    ['/modules/bare.js', true],
    ['/modules/state.js', true],
    ['/modules/bare.js', true],
  ]);
  expect(await engine.run(`fetch('http://[').catch(({ name }) => name)`, view))
    .toBe('TypeError');
  await engine.end();
});

test('an error event has the error and the release set before it', async ({ page, engine }) => {
  await openRuntimePage(page);
  const view = await show(page, 'view');
  await view.evaluate((element) => {
    Object.assign(globalThis, { details: [] });
    element.addEventListener('error', (event) => {
      const { error, release, fileName, sourceMap } = (event as CustomEvent)
        .detail;
      (globalThis as unknown as { details: unknown[] }).details.push({
        message: error.message,
        own: error instanceof TypeError && error.stack!.includes(error.message),
        release: String(release),
        fileName,
        sourceMap,
      });
    });
  });
  await engine.run(
    `void (() => {
      const [reported, released, timer, promise, unset] = ['reported', 'released', 'timer', 'promise', 'unset'].map((text) => new TypeError(text))
      _ReportError(reported)
      _SetSourceMapRelease({ release: '1' })
      _ReportError(released)
      setTimeout(() => {
        void Promise.reject(promise)
        // After the task in which the browser tells of the rejection.
        setTimeout(() => { _SetSourceMapRelease({}); _ReportError(unset) }, 50)
        throw timer
      })
    })()`,
    view,
  );
  await expect.poll(() =>
    page.evaluate(() =>
      (globalThis as unknown as { details: unknown[] }).details
    )
  ).toEqual(
    [
      ['reported', ''],
      ['released', '1'],
      ['timer', '1'],
      ['promise', '1'],
      ['unset', 'undefined'],
    ].map(([message, release]) => ({
      message,
      own: true,
      release,
      fileName: 'lepus.js',
      sourceMap: { offset: { line: 2, col: 0 } },
    })),
  );
  await engine.end();
  await page.evaluate(() => {
    globalThis.viewErrors = [];
  });
});

test('a context of lynx gives a listener the event and a listener\'s error to its card', async ({ page, engine }) => {
  await openRuntimePage(page);
  const view = await show(page, 'view');
  await show(page, 'beside');
  await keepErrors(page);
  const heard = await engine.run(
    `(() => {
      const heard = []
      const core = lynx.getCoreContext()
      core.addEventListener('x', ({ type, data, origin }) => heard.push([type, data, origin]))
      core.addEventListener('x', () => { heard.push('last'); throw new TypeError('listener') })
      core.dispatchEvent({ type: 'x', data: 1 })
      return heard
    })()`,
    view,
  );
  expect(heard).toEqual([['x', 1, 'CoreContext'], 'last']);
  await expectErrors(page, [['view', 'TypeError: listener', 'lepus.js']]);
  await engine.end();
});

test('the engine of a view\'s first card is freed when the view shows another', async ({ page, engine }) => {
  await openRuntimePage(page);
  const view = await show(page, 'view');
  await view.evaluate((element) => {
    (element as LynxViewElement).url += '?again';
  });
  await expect.poll(() =>
    engine.worker.evaluate(() => tap.engines.map(({ freed }) => freed))
  ).toEqual([1, 0]);
  await drawn(view);
  await engine.end();
});

// With `gc()`, for the question whether anything holds the scope of a removed card.
const collectingTest = test.extend({ browser: collectingBrowser });

collectingTest(
  'views removed while they start report nothing, and leave no engine and no scope',
  async ({ page, engine }) => {
    await openRuntimePage(page);
    const removed = await page.evaluate(async ([url, style]) => {
      const turn = () =>
        new Promise<void>((resolve) => {
          const { port1, port2 } = new MessageChannel();
          port1.onmessage = () => {
            resolve();
          };
          port2.postMessage(0);
        });
      const instants: {
        list?: 'sent' | 'received';
        type?: string;
        turns: number;
      }[] = [
        // Before anything, before the card's start, after it, and at its first screen.
        { turns: 0 },
        { list: 'sent', type: 'open', turns: 0 },
        ...Array.from({ length: 21 }, (_, turns) => ({
          list: 'sent' as const,
          type: 'start',
          turns,
        })),
        { list: 'received', type: 'flush', turns: 0 },
        { list: 'received', type: 'flush', turns: 1 },
      ];
      const started: boolean[] = [];
      for (const { list, type, turns } of instants) {
        const at = engineCards.length;
        const view = document.createElement(lynxViewTag) as LynxViewElement;
        view.style.cssText = style;
        view.url = url;
        document.body.append(view);
        const has = (list: 'sent' | 'received', type: string) =>
          engineCards[at]?.[list].some((message) => message.type === type)
            ?? false;
        if (list !== undefined) { while (!has(list, type!)) await turn(); }
        for (let count = 0; count < turns; count += 1) await turn();
        view.remove();
        started.push(has('sent', 'start'));
      }
      return {
        cards: engineCards.length,
        // That the first instants are before the start.
        early: started.slice(0, 2),
        views: document.querySelectorAll(lynxViewTag).length,
      };
    }, [CARD, STYLE] as const);
    expect(removed).toEqual({
      cards: removed.cards,
      early: [false, false],
      views: 0,
    });
    expect(removed.cards).toBeGreaterThanOrEqual(24);
    // The Worker has read every message: each card was opened.
    await expect.poll(() => engine.worker.evaluate(() => tap.scopes.size))
      .toBe(removed.cards);
    await engine.end();
    const engines = await engine.worker.evaluate(() => tap.engines.length);
    expect(engines).toBeGreaterThan(0);
    expect(engines).toBeLessThan(removed.cards);

    await engine.worker.evaluate(() => {
      Object.assign(globalThis, {
        scopes: [...tap.scopes.values()].map((scope) => new WeakRef(scope)),
      });
      tap.scopes.clear();
    });
    await expect.poll(() =>
      engine.worker.evaluate(() => {
        void gc!();
        return (globalThis as unknown as { scopes: WeakRef<object>[] }).scopes
          .filter((scope) => scope.deref() !== undefined).length;
      })
    ).toBe(0);
    await show(page, 'after');
    await engine.end();
  },
);

test('a card and the card of its frame share the instance, the font of the page and the end', async ({ page, engine }) => {
  await openRuntimePage(page);
  const outer = await addView(
    page,
    'outer',
    '/dist/web-core-wasm-frame.web.bundle',
    STYLE,
  );
  const inner = outer.locator('lynx-view-exp');
  await drawn(inner);
  await expect(inner.locator('#framed')).toHaveCSS('height', '50px');
  await expect(inner).toHaveCSS('height', '50px');
  const frame = (await inner.boundingBox())!;
  await expect.poll(() => outer.locator('#below').boundingBox())
    .toEqual({ x: frame.x, y: frame.y + 50, width: 30, height: 20 });
  // The first is told the height of the second.
  expect((await engine.sent(outer, 'frameHeight')).map(({ height }) => height))
    .toEqual([50]);
  for (const view of [outer, inner]) {
    const [start] = await engine.sent(view, 'start');
    expect(start!['hostFontFamily']).toBe('"Noto Sans SC"');
  }
  expect(
    await engine.worker.evaluate(() =>
      tap.engines.map(({ instance, freed }) => [instance, freed])
    ),
  ).toEqual([[0, 0], [0, 0]]);
  expect(engineWorkers(page)).toHaveLength(1);
  await engine.end();
  expect(
    await page.evaluate(() => engineCards.map(({ sent }) => sent.at(-1)!.type)),
  ).toEqual(['close', 'close']);
});

test('a bundle a card asks for twice is fetched once, by the page', async ({ page, engine }) => {
  const lazy = '/dist/basic-pink-rect.web.bundle';
  const requests: string[] = [];
  page.on('request', (request) => {
    requests.push(new URL(request.url()).pathname);
  });
  await openRuntimePage(page);
  const view = await show(page, 'view');
  for (let asked = 0; asked < 2; asked += 1) {
    const answer = await engine.run(
      `new Promise((resolve) => { lynx.fetchBundle('${lazy}').then(resolve) })`,
      view,
    );
    expect(answer).toMatchObject({ url: lazy, code: 0 });
  }
  expect(requests.filter((path) => path === lazy)).toHaveLength(1);
  const asked = await view.evaluate(() =>
    engineCards[0]!.received.filter(({ type, call }) =>
      type === 'pageRequest' && call === 'loadBundle'
    ).length
  );
  expect(asked).toBe(1);
  await engine.end();
});

test('a main-thread module that fails and one that is no URL are an error of the view each', async ({ page }) => {
  await page.route('**/throws.js', (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: `throw new TypeError('no module')`,
    }));
  await openRuntimePage(page);
  await keepErrors(page);
  const view = page.locator('#view');
  await page.evaluate(([url, style]) => {
    const view = document.createElement(lynxViewTag) as LynxViewElement;
    view.id = 'view';
    view.style.cssText = style;
    Object.assign(view, { mainThreadModules: { gone: '/throws.js' } });
    view.url = url;
    document.body.append(view);
  }, [CARD, STYLE] as const);
  await drawn(view);
  const url = new URL('/throws.js', page.url()).href;
  await expectErrors(page, [[
    'view',
    `Error: the main-thread module gone at ${url} failed to load: no module`,
    url,
  ]]);
  await view.evaluate((view) => {
    errorsKept.length = 0;
    Object.assign(view, { mainThreadModules: { bad: 'http://[' } });
  });
  await expectErrors(page, [['view', expect.any(String), expect.any(String)]]);
});

/** Opens the card that reads its names, and what it has read then and after updates of the global props. */
async function expectStartNames(page: Page, engine: EngineTap): Promise<void> {
  await serveScript(page, 'names', START_NAMES);
  await page.evaluate((style) => {
    const view = document.createElement(lynxViewTag) as LynxViewElement;
    view.id = 'names';
    view.style.cssText = style;
    view.globalProps = {
      first: 1,
    } as unknown as LynxViewElement['globalProps'];
    view.url = '/names.lynxml';
    document.body.append(view);
  }, STYLE);
  const view = page.locator('#names');
  await drawn(view);
  expect(await engine.run('atStart', view)).toEqual(AT_START);
  // A bare call uses the function the card replaced.
  expect(await engine.run('created', view)).toBe(1);
  let props = { first: 1 };
  for (const more of [{ second: 2 }, { third: 3 }]) {
    props = { ...props, ...more };
    await view.evaluate(
      (view, more) =>
        (view as LynxViewElement).updateGlobalProps(
          more as unknown as LynxViewElement['globalProps'],
        ),
      more,
    );
    await expect.poll(() => engine.run('props()', view)).toEqual(props);
  }
}

/** What the view of a card whose script does not parse reports. */
async function syntaxError(page: Page): Promise<ViewError> {
  await serveScript(page, 'bad', 'let = = 1');
  await keepErrors(page);
  await addView(page, 'bad', '/bad.lynxml', STYLE);
  await reported(page);
  const [error, ...more] = await page.evaluate(() => errorsKept);
  expect(more).toEqual([]);
  await page.evaluate(() => {
    globalThis.viewErrors = [];
  });
  return error!;
}

test('where scripts need a nonce a card runs as it does without a policy', async ({ page, engine }) => {
  await openRuntimePage(page);
  const free = await syntaxError(page);
  expect(free[1]).toContain('SyntaxError');

  await openRuntimePage(page, { nonce: 'bm9uY2U=' });
  // Not in the evaluated call itself, which a policy does not bind.
  const refused = await page.evaluate(() =>
    new Promise((resolve) => {
      setTimeout(() => {
        try {
          resolve((0, eval)('1'));
        } catch (error) {
          resolve((error as Error).name);
        }
      });
    })
  );
  expect(refused).toBe('EvalError');
  const view = await show(page, 'view');
  await expect(view.locator('[l-run], [l-loose]')).not.toHaveCount(0);
  await expectStartNames(page, engine);
  expect(await syntaxError(page)).toEqual(free);
  await engine.end();
});

// Without the taps, whose script the policies would bind too, and which fail a
// test whose view reports an error.
base.describe('the file of the Worker', () => {
  base.use(desktop);

  /** Serves the file with a policy for scripts. */
  const withPolicy = (page: Page, sources: string) =>
    page.route(ENGINE_WORKER, async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        headers: {
          ...response.headers(),
          'content-security-policy': `script-src 'self' ${sources}`,
        },
      });
    });

  base(
    'draws a card where its policy lets a string be evaluated',
    async ({ page }) => {
      await withPolicy(page, `'wasm-unsafe-eval' 'unsafe-eval'`);
      await openRuntimePage(page);
      await keepErrors(page);
      await show(page, 'view');
      expect(await page.evaluate(() => errorsKept)).toEqual([]);
    },
  );

  base(
    'makes a view report once a policy that does not',
    async ({ page }) => {
      await withPolicy(page, `'wasm-unsafe-eval'`);
      await openRuntimePage(page);
      await keepErrors(page);
      const view = await addView(page, 'view', CARD, STYLE);
      await reported(page);
      await expect.poll(() => page.evaluate(() => errorsKept)).toEqual([
        ['view', expect.stringContaining('unsafe-eval'), expect.any(String)],
      ]);
      await expect(view.locator('[part="page"] > *')).toHaveCount(0);
    },
  );

  base('that is missing is the error of one view', async ({ page }) => {
    let requests = 0;
    // The Worker of the entry and that of the first view.
    await page.route(ENGINE_WORKER, (route) => {
      requests += 1;
      return requests <= 2 ? route.fulfill({ status: 404 }) : route.continue();
    });
    await page.addInitScript(() => {
      Object.assign(globalThis, { failedWorkers: 0 });
      globalThis.Worker = class extends Worker {
        constructor(url: string | URL, options?: WorkerOptions) {
          super(url, options);
          this.addEventListener('error', () => {
            (globalThis as unknown as { failedWorkers: number })
              .failedWorkers += 1;
          });
        }
      };
    });
    await openRuntimePage(page);
    await page.waitForFunction(() =>
      (globalThis as unknown as { failedWorkers: number }).failedWorkers === 1
    );
    await keepErrors(page);
    await addView(page, 'first', CARD, STYLE);
    const failed: ViewError[] = [
      ['first', 'Error: the engine\'s Worker failed to load', ''],
    ];
    await reported(page);
    expect(await page.evaluate(() => errorsKept)).toEqual(failed);
    await show(page, 'second');
    expect(await page.evaluate(() => errorsKept)).toEqual(failed);
  });
});
