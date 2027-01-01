// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The whole runtime of `web-core-wasm` with one compiled ReactLynx card,
// `web-core-wasm-page`: the browser's boxes and text against the engine's own
// numbers, which are read from the flushes (`support/flushes.ts`), and what the
// page sends for a scroll, a click, a key, a wheel turn and a change of its size.
//
// The document has no `Cross-Origin-Opener-Policy` and no
// `Cross-Origin-Embedder-Policy` header, and the first test asserts that it is not
// cross-origin isolated: the runtime needs neither.
//
// A place is compared to 1/64 px, the step the browser lays out in, and a run of
// text to 0.5 px.

import type { Locator, Page } from '@playwright/test';
import type { LynxViewElement } from '@lynx-js/web-core/client';

import { encodeReports } from '../../../web-core-wasm/ts/scroll/machine/wire.ts';
import { expect } from '../../fixtures.js';
import { type EngineTap, test as base } from './support/engine-tap.js';
import { EngineTree } from './support/flushes.js';
import { desktop } from './support/input.js';
import { openRuntimePage } from './support/runtime-page.js';
import { addView, drawn } from './support/view.js';

const CARD = '/dist/web-core-wasm-page.web.bundle';
const AT = { x: 10, y: 20 };
const STYLE =
  `position: absolute; left: ${AT.x}px; top: ${AT.y}px; width: 400px; height: 300px`;

/** How far a run may be drawn from where the engine put it, in px. */
const TEXT_STEP = 0.5;

interface Drawn {
  text: string;
  left: number;
  width: number;
  boxWidth: number;
  height: number;
  baseline: number;
  /** How many rectangles its characters have: one, when the browser did not break it. */
  rects: number;
  /** Whether its middle is a point of the run itself. */
  hit: boolean;
}

/** Each line of runs of the text of node `id`, against the padding box of its element. */
const linesOf = (view: Locator, id: number): Promise<Drawn[][]> =>
  view.evaluate((view, id) => {
    const host = engineElements.get(id)!;
    const style = getComputedStyle(host);
    const box = host.getBoundingClientRect();
    const left = box.left + Number.parseFloat(style.borderLeftWidth);
    const top = box.top + Number.parseFloat(style.borderTopWidth);
    const lines = [...host.querySelector(':scope > [l-text]')!.children];
    return lines.map((line) => {
      const runs = line.matches('[l-run]')
        ? [line]
        : [...line.querySelectorAll('[l-run]')];
      return runs.map((run) => {
        const text = run.textContent!;
        const range = document.createRange();
        range.selectNodeContents(run);
        const characters = range.getBoundingClientRect();
        const rects = range.getClientRects().length;
        const mark = document.createElement('span');
        mark.style.cssText =
          'position: static; display: inline-block; width: 0; height: 0; vertical-align: baseline';
        run.append(mark);
        const baseline = mark.getBoundingClientRect().bottom - top;
        mark.remove();
        const own = run.getBoundingClientRect();
        return {
          text,
          left: characters.left - left,
          width: characters.width,
          boxWidth: own.width,
          height: own.height,
          baseline,
          rects,
          hit: view.shadowRoot!.elementFromPoint(
            own.left + own.width / 2,
            own.top + own.height / 2,
          ) === run,
        };
      });
    });
  }, id);

/** The flushes the card of `view` has sent. */
const flushCount = (view: Locator): Promise<number> =>
  view.evaluate((element) =>
    engineCards.findLast(({ view }) => view === element)!.received
      .filter(({ type }) => type === 'flush').length
  );

/** Two frames of the page and two turns of the engine: what a change causes has been sent. */
async function settle(
  page: Page,
  engine: EngineTap,
  view: Locator,
): Promise<void> {
  for (let turn = 0; turn < 2; turn += 1) {
    await page.evaluate(() =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      })
    );
    await engine.run('0', view);
  }
}

const classed = (view: Locator, name: string): Locator =>
  view.locator(`.${name}`).first();

const heightOf = (view: Locator): Promise<number> =>
  view.evaluate((element) => element.getBoundingClientRect().height);

/** The number of messages the page has sent for the card of `view`. */
const sentCount = (view: Locator): Promise<number> =>
  view.evaluate((element) =>
    engineCards.findLast(({ view }) => view === element)!.sent.length
  );

/** That each run of text is drawn where the engine laid it out. `tree` has its elements. */
async function expectRuns(view: Locator, tree: EngineTree): Promise<void> {
  const texts = [...tree.nodes.values()].filter(({ lines }) =>
    lines !== undefined
  );
  const wrong: unknown[] = [];
  let runs = 0;
  for (const { id, lines } of texts) {
    const found = await linesOf(view, id);
    expect(found.map((line) => line.map(({ text }) => text)))
      .toEqual(lines!.map((line) => line.runs.map(({ text }) => text)));
    lines!.forEach(({ baseline, height, runs: laidOut }, line) => {
      laidOut.forEach((run, at) => {
        runs += 1;
        const own = found[line]![at]!;
        const near = (a: number, b: number) => Math.abs(a - b) <= TEXT_STEP;
        if (
          !near(own.left, run.x) || !near(own.width, run.width)
          || !near(own.boxWidth, run.width) || !near(own.height, height)
          || !near(own.baseline, baseline) || own.rects !== 1 || !own.hit
        ) wrong.push({ own, run, baseline, height });
      });
    });
  }
  expect(wrong).toEqual([]);
  expect(runs).toBeGreaterThanOrEqual(4);
}

/** A page with the card in the view `#a`. */
const test = base.extend<{ view: Locator }>({
  view: async ({ page, engine: _ }, use) => {
    await page.addInitScript(() => {
      Object.assign(globalThis, { loads: [] });
      document.addEventListener('load', (event) => {
        const { target } = event;
        if (
          !(target instanceof HTMLElement) || target.localName !== lynxViewTag
        ) return;
        const { detail, bubbles, composed, cancelable } = event as CustomEvent;
        (globalThis as unknown as { loads: unknown[] }).loads.push({
          id: target.id,
          detail,
          bubbles,
          composed,
          cancelable,
        });
      }, true);
    });
    await openRuntimePage(page, { css: 'body { height: 3000px }' });
    const view = await addView(page, 'a', CARD, STYLE);
    await drawn(view);
    await page.waitForFunction(() =>
      (globalThis as unknown as { loads: unknown[] }).loads.length > 0
    );
    await use(view);
  },
});

test.use(desktop);

test('a card starts in the engine\'s Worker, in a page that is not cross-origin isolated', async ({ page, engine, view }) => {
  expect(
    await page.evaluate(() => [crossOriginIsolated, typeof SharedArrayBuffer]),
  ).toEqual([false, 'undefined']);
  expect(
    await engine.worker.evaluate(() => [
      crossOriginIsolated,
      typeof SharedArrayBuffer,
    ]),
  ).toEqual([false, 'undefined']);
  await settle(page, engine, view);
  expect(
    await page.evaluate(() =>
      (globalThis as unknown as { loads: unknown[] }).loads
    ),
  ).toEqual([{
    id: 'a',
    detail: { statusCode: 0, statusMessage: 'success', url: CARD },
    bubbles: true,
    composed: true,
    cancelable: true,
  }]);
  await expect(page.locator('iframe')).toHaveCount(0);
  expect(await engine.worker.evaluate(() => [...tap.scopes.keys()]))
    .toEqual([await engine.cardOf(view)]);
  expect(
    page.workers().map((worker) =>
      /(?:background|decode|engine)-worker/.exec(worker.url())?.[0]
    ).toSorted(),
  ).toEqual(['background-worker', 'decode-worker', 'engine-worker']);
  // The first screen is one flush.
  expect(
    await view.evaluate(() =>
      engineCards[0]!.received.filter(({ type }) => type === 'flush')
        .map(({ buffer }) => Object.prototype.toString.call(buffer))
    ),
  ).toEqual(['[object ArrayBuffer]']);
  expect(await engine.sent(view, 'start')).toMatchObject([{
    url: CARD,
    viewport: {
      width: 400,
      height: 300,
      snapRatio: 1,
      autoWidth: false,
      autoHeight: false,
    },
  }]);
  // Nothing the card draws is a custom element or has a shadow root.
  expect(
    await view.evaluate(({ shadowRoot }) => [
      [...shadowRoot!.querySelectorAll('*')].filter((element) =>
        element.localName.includes('-') || element.shadowRoot !== null
      ).length,
      ['x-view', 'x-text', 'scroll-view'].filter((tag) =>
        customElements.get(tag) !== undefined
      ),
    ]),
  ).toEqual([0, []]);
});

test('the boxes and the runs of text are where the engine laid them out', async ({ view }) => {
  const tree = await EngineTree.of(view);
  await tree.expectBoxes();
  await expectRuns(view, tree);
  const body = tree.find('class', 'body').lines!;
  // It wraps, and begins with its first word.
  expect(body.length).toBeGreaterThanOrEqual(2);
  expect(body[0]!.runs[0]!.text).toMatch(/^Hello/);
  const font = await view.locator('[l-run]').first().evaluate((run) => {
    const style = getComputedStyle(run);
    return [
      style.fontFamily,
      style.fontWeight,
      style.fontSynthesisWeight,
      style.fontStyle,
    ];
  });
  expect(font).toEqual(['"Noto Sans SC"', '400', 'auto', 'normal']);
});

test('a view in the shadow root of another has the rules of the package', async ({ view }) => {
  // The sheets of the document do not reach it.
  const style = await view.evaluate(({ shadowRoot }) => {
    const nested = document.createElement(lynxViewTag);
    shadowRoot!.append(nested);
    const { containerName, containerType, contain } = getComputedStyle(nested);
    nested.remove();
    return [containerName, containerType, contain];
  });
  expect(style).toEqual(['lynx-view', 'inline-size', 'strict']);
});

test('a scroll-view scrolls as far as the engine says and tells it where it is', async ({ page, engine, view }) => {
  const tree = await EngineTree.of(view);
  await tree.link();
  const list = tree.find('class', 'list');
  const scroller = classed(view, 'list');
  const size = await scroller.evaluate((element) => ({
    height: element.scrollHeight,
    client: element.clientHeight,
    overflow: getComputedStyle(element).overflowY,
  }));
  expect(size).toEqual({
    height: Math.round(list.scrollHeight),
    client: size.client,
    overflow: 'scroll',
  });
  expect(list.scrollHeight).toBeGreaterThan(size.client);

  const row = classed(view, 'row');
  const fixed = classed(view, 'fixed');
  const [rowAt, fixedAt] = [await row.boundingBox(), await fixed.boundingBox()];
  const flushes = await flushCount(view);
  await scroller.evaluate((element) => {
    element.scrollTop = 50;
  });
  const reports = () =>
    view.evaluate(() =>
      engineCards[0]!.sent.filter(({ type }) => type === 'scroll')
        .map(({ reports }) => [...(reports as Float64Array[]).at(-1)!])
    );
  await expect.poll(async () => (await reports()).at(-1)).toEqual([
    ...encodeReports({
      applied: 0,
      reports: [{
        id: list.id,
        offset: { x: 0, y: 50 },
        delta: { x: 0, y: 0 },
        ended: false,
        userMoved: false,
        state: {
          pressed: false,
          flung: false,
          run: 'none',
          autoScroll: 'off',
          reach: { x: 0, y: 0 },
        },
      }],
    }),
  ]);
  // The background script hears of it and sets the `id`, which is the one flush.
  await expect(scroller).toHaveAttribute('id', 'scroll 50');
  await settle(page, engine, view);
  // The offset is all that is sent.
  const events = await engine.sent(view, 'event');
  expect(events.filter(({ name }) => String(name).includes('scroll')))
    .toEqual([]);
  expect(await flushCount(view)).toBe(flushes + 1);
  expect(await scroller.evaluate(({ scrollTop }) => scrollTop)).toBe(50);
  expect(await row.boundingBox()).toEqual({ ...rowAt!, y: rowAt!.y - 50 });
  expect(await fixed.boundingBox()).toEqual(fixedAt);
});

test('a fixed box stays in the page root, or in the view that contains it', async ({ page, view }) => {
  const root = view.locator('[l-root]');
  const fixed = classed(view, 'fixed');
  const within = async () => {
    const [a, b] = [(await root.boundingBox())!, (await fixed.boundingBox())!];
    return [b.x - a.x, b.y - a.y];
  };
  const before = await within();
  await page.evaluate(() => {
    scrollTo(0, 100);
  });
  expect((await root.boundingBox())!.y).toBe(AT.y - 100);
  expect(await within()).toEqual(before);

  const tree = await EngineTree.of(view);
  const pinned = tree.find('class', 'pinned');
  const drawnAt = await classed(view, 'pinned').evaluate((element) => {
    const around = element.parentElement!;
    const { contain, borderLeftWidth, borderTopWidth } = getComputedStyle(
      around,
    );
    const [own, box] = [
      element.getBoundingClientRect(),
      around.getBoundingClientRect(),
    ];
    return {
      contain,
      x: own.left - box.left - Number.parseFloat(borderLeftWidth),
      y: own.top - box.top - Number.parseFloat(borderTopWidth),
    };
  });
  expect(pinned.fixed).toBe(true);
  expect(drawnAt).toEqual({
    contain: expect.stringContaining('paint'),
    x: pinned.box.x,
    y: pinned.box.y,
  });
});

test('a tap changes the class and the text of the card, each in its place', async ({ page, engine, view }) => {
  const flushes = await flushCount(view);
  const button = classed(view, 'button');
  await expect(button).toHaveCSS('background-color', 'rgb(51, 85, 170)');
  await classed(view, 'badge').click();
  await expect(button).toHaveCSS('background-color', 'rgb(204, 51, 85)');
  await settle(page, engine, view);
  // What the background script made of the tap is one flush.
  expect(await flushCount(view)).toBe(flushes + 1);
  const tree = await EngineTree.of(view);
  await tree.expectBoxes();
  await expectRuns(view, tree);
  expect(tree.find('class', 'body').lines![0]!.runs[0]!.text)
    .toMatch(/^Tapped/);

  await classed(view, 'badge').click();
  await expect(button).toHaveCSS('background-color', 'rgb(51, 85, 170)');
});

test('a click names the inline element it is on, and one nobody hears changes nothing', async ({ page, engine, view }) => {
  const flushes = await flushCount(view);
  const picture = (await classed(view, 'picture').boundingBox())!;
  await page.mouse.click(picture.x + 4, picture.y + 4);
  await settle(page, engine, view);
  expect(await flushCount(view)).toBe(flushes);

  const tree = await EngineTree.of(view);
  const strong = tree.find('class', 'strong').id;
  const run = tree.find('class', 'body').lines!.flatMap(({ runs }) => runs)
    .find(({ text }) => text === 'laid out')!;
  expect(run.inline).toBe(strong);
  const before = (await engine.sent(view, 'event')).length;
  const box = (await view.locator('[l-run]', { hasText: /^laid out$/ })
    .boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect.poll(async () =>
    (await engine.sent(view, 'event')).slice(before)
      .map(({ name, target, bubbles }) => [name, target, bubbles])
  ).toEqual([['tap', strong, true]]);
});

test('a key outside the view names no target, and a wheel turn has its place and delta', async ({ page, engine, view }) => {
  const last = async (name: string) =>
    (await engine.sent(view, 'event')).findLast((event) =>
      event['name'] === name
    );
  await page.keyboard.press('Shift+Q');
  await expect.poll(() => last('keydown')).toMatchObject({ target: null });
  // The card has in its `id` what its background script heard.
  await expect(classed(view, 'card')).toHaveAttribute('id', 'Q KeyQ true|');

  const card = (await classed(view, 'card').boundingBox())!;
  await page.mouse.move(card.x + 4, card.y + 4);
  await page.mouse.wheel(0, 30);
  // The place is read as the listener runs, before the document scrolls by it.
  await expect.poll(() => last('wheel')).toMatchObject({
    facts: {
      kind: 'wheel',
      x: card.x + 4 - AT.x,
      y: card.y + 4 - AT.y,
      deltaX: 0,
      deltaY: 30,
    },
  });
  await expect(classed(view, 'card'))
    .toHaveAttribute('id', 'Q KeyQ true|wheel 30');
});

test('a new width lays the page out again, and a transform around the view does not', async ({ page, engine, view }) => {
  const flushes = await flushCount(view);
  await view.evaluate((element) => {
    (element as HTMLElement).style.width = '500px';
  });
  const widths = async () =>
    (await engine.sent(view, 'resize')).map(({ viewport }) =>
      (viewport as { width: number }).width
    );
  await expect.poll(widths).toEqual([500]);
  await expect.poll(() => flushCount(view)).toBeGreaterThan(flushes);
  await settle(page, engine, view);
  await (await EngineTree.of(view)).expectBoxes();
  await page.evaluate(() => {
    document.body.style.transform = 'scale(0.5)';
  });
  await settle(page, engine, view);
  expect(await widths()).toEqual([500]);
});

test('a second view has an engine of its own and the fonts sent before', async ({ page, engine, view }) => {
  const second = await addView(
    page,
    'b',
    CARD,
    'position: absolute; left: 10px; top: 400px; width: 300px; height: 280px',
  );
  await drawn(second);
  await settle(page, engine, second);
  expect(await engine.cardOf(second)).not.toBe(await engine.cardOf(view));
  expect(await engine.worker.evaluate(() => tap.engines.length)).toBe(2);
  expect(await flushCount(second)).toBe(1);
  await (await EngineTree.of(second)).expectBoxes();
  expect(await page.evaluate(() => fontsSent))
    .toEqual(['Noto Sans SC', 'Press Start 2P']);
  expect(
    await page.evaluate(() =>
      (globalThis as unknown as { loads: { id: string }[] }).loads
        .map(({ id }) => id)
    ),
  ).toEqual(['a', 'b']);

  // Each engine goes with its view, whose card says nothing after its end.
  const flushes = await flushCount(view);
  await page.evaluate(() => {
    document.getElementById('a')!.remove();
  });
  await expect.poll(() =>
    engine.worker.evaluate(() => tap.engines.map(({ freed }) => freed))
  ).toEqual([1, 0]);
  await settle(page, engine, second);
  expect(
    await page.evaluate(() => {
      const { sent, received } = engineCards[0]!;
      return [
        sent.at(-1)!.type,
        received.filter(({ type }) => type === 'flush').length,
      ];
    }),
  ).toEqual(['close', flushes]);
});

test('a view with height="auto" is as tall as its page', async ({ page, engine, view: _ }) => {
  await page.evaluate((url) => {
    const view = document.createElement(lynxViewTag) as LynxViewElement;
    view.id = 'c';
    view.style.cssText =
      'position: absolute; left: 450px; top: 20px; width: 300px';
    view.setAttribute('height', 'auto');
    view.url = url;
    document.body.append(view);
  }, CARD);
  const view = page.locator('#c');
  await drawn(view);
  const rootHeight = async () => {
    const tree = await EngineTree.of(view);
    return tree.node(tree.root).box.height;
  };
  /** The viewports sent after the start. */
  const resizes = async () =>
    (await engine.sent(view, 'resize')).map(({ viewport }) => viewport);
  /** That the element has the height of the page root, which is more than `least`. */
  const expectAsTall = async (least: number) => {
    const height = await rootHeight();
    expect(height).toBeGreaterThan(least);
    expect(Math.abs(await heightOf(view) - height)).toBeLessThanOrEqual(1 / 64);
  };
  const viewport = {
    width: 300,
    height: desktop.viewport.height,
    snapRatio: 1,
    autoWidth: false,
    autoHeight: true,
  };
  expect(await engine.sent(view, 'start')).toMatchObject([{ viewport }]);
  await settle(page, engine, view);
  await expectAsTall(100);
  await expect(view).toHaveCSS('contain', 'content');
  expect([await flushCount(view), await resizes()]).toEqual([1, []]);
  await (await EngineTree.of(view)).expectBoxes();

  // A browser window lower than the page does not clip it. The emulated ratio
  // changes `devicePixelRatio` and not what the browser snaps borders to, which is
  // what is sent.
  const session = await page.context().newCDPSession(page);
  const window = (height: number, deviceScaleFactor: number) =>
    session.send('Emulation.setDeviceMetricsOverride', {
      width: desktop.viewport.width,
      height,
      deviceScaleFactor,
      mobile: false,
    });
  await window(150, 2.75);
  const low = { ...viewport, height: 150 };
  await expect.poll(resizes).toEqual([low]);
  await settle(page, engine, view);
  await expectAsTall(150);
  expect(await page.evaluate(() => devicePixelRatio)).toBe(2.75);
  expect(await resizes()).toEqual([low]);
  await window(desktop.viewport.height, 1);
  await expect.poll(resizes).toEqual([low, viewport]);

  await view.evaluate((element) => {
    element.removeAttribute('height');
  });
  await expect.poll(rootHeight).toBe(0);
  await settle(page, engine, view);
  expect(await heightOf(view)).toBe(0);
  expect((await resizes()).at(-1))
    .toEqual({ ...viewport, height: 0, autoHeight: false });
  const flushes = await flushCount(view);
  await view.evaluate((element) => {
    element.setAttribute('height', 'auto');
  });
  await expect.poll(rootHeight).toBeGreaterThan(0);
  await settle(page, engine, view);
  await expectAsTall(100);
  expect(await flushCount(view)).toBe(flushes + 1);
  await engine.end();
});

test('a flush the page cannot read is one error event and ends the card', async ({ page, engine, view }) => {
  await view.evaluate((element) => {
    Object.assign(globalThis, { errorEvents: [] });
    element.addEventListener('error', (event) => {
      const { detail, bubbles, composed, cancelable } = event as CustomEvent;
      const { sourceMap, error, release, fileName } = detail;
      (globalThis as unknown as { errorEvents: unknown[] }).errorEvents.push({
        fromShadowRoot: event.composedPath()[0] === element.shadowRoot,
        sourceMap,
        isError: error instanceof Error,
        message: error.message,
        release,
        fileName,
        bubbles,
        composed,
        cancelable,
      });
    });
  });
  await engine.worker.evaluate((card) => {
    self.postMessage({
      card,
      message: { type: 'flush', buffer: new ArrayBuffer(8) },
    });
  }, await engine.cardOf(view));
  const errors = () =>
    page.evaluate(() =>
      (globalThis as unknown as { errorEvents: unknown[] }).errorEvents
    );
  const expected = [{
    fromShadowRoot: true,
    sourceMap: { offset: { line: 2, col: 0 } },
    isError: true,
    message: 'the buffer is shorter than the header',
    release: '',
    fileName: '',
    bubbles: true,
    composed: true,
    cancelable: true,
  }];
  await expect.poll(errors).toEqual(expected);
  const sent = await sentCount(view);
  await page.mouse.click(AT.x + 40, AT.y + 40);
  await page.evaluate(() =>
    new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    })
  );
  expect(await sentCount(view)).toBe(sent);
  expect(await errors()).toEqual(expected);
  // The engine itself reported nothing.
  expect(
    await view.evaluate(() =>
      engineCards[0]!.received.filter(({ type }) =>
        type === 'error' || type === 'scriptError'
      )
    ),
  ).toEqual([]);
  await engine.end();
  await page.evaluate(() => {
    globalThis.viewErrors = [];
  });
});
