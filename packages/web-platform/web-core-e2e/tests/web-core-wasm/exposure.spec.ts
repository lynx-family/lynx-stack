// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The exposure of the nodes of a view (`ts/runtime/exposure-services.ts` of
// `web-core-wasm`) over the UI-op applier: what each node hears as a scroll
// container moves it in and out, the records for the global events, the attributes
// and the switch. It needs the browser's `IntersectionObserver` and a layout. Two
// cards say what their background scripts hear of it.
//
// The browser runs the observers of one frame in one task, in an order of its own,
// and the services give the records of 50 ms in one batch. So the nodes a frame
// changed are in one batch, in any order.

import type { Page } from '@playwright/test';

import { LAYOUT_SCROLL_EXTENT } from '../../../web-core-wasm/ts/ops.ts';
import type * as Services from '../../../web-core-wasm/ts/runtime/exposure-services.ts';
import { expect } from '../../fixtures.js';
import { type ApplierPage, DIST, test } from './support/applier-page.js';
import { test as cardTest } from './support/card-view.js';
import { desktop } from './support/input.js';

type Appear = [node: number, name: string];
type Record = [
  node: number,
  exposureId: string | null,
  scene: string,
  appeared: boolean,
];

declare global {
  // eslint-disable-next-line no-var
  var exposureServices: Services.ExposureServices;
  /** What the services have told since the page was opened. */
  // eslint-disable-next-line no-var
  var exposureTold: { appears: Appear[]; batches: Record[][] };
}

const byNode = (a: Appear | Record, b: Appear | Record) => a[0] - b[0];

/** Longer than the services hold a batch back (50 ms). */
const SETTLE_MS = 500;

/** A view of 400 by 300 whose content is 1000 px tall. */
class Exposure {
  readonly page: Page;
  readonly applierPage: ApplierPage;
  #appears = 0;
  #batches = 0;

  constructor(applierPage: ApplierPage) {
    this.applierPage = applierPage;
    this.page = applierPage.page;
  }

  async open(): Promise<void> {
    await this.page.evaluate(async (dist) => {
      const { ExposureServices }: typeof Services = await import(
        `${dist}/runtime/exposure-services.js`
      );
      globalThis.exposureTold = { appears: [], batches: [] };
      globalThis.exposureServices = new ExposureServices({
        elementOf: (id) => applier.elementOf(id),
        scrollerAbove: (element) => applier.scrollerAbove(element),
        onAppear: (...told) => {
          exposureTold.appears.push(told);
        },
        onRecords: (records) => {
          exposureTold.batches.push(
            records.map((
              { target, exposureID, exposureScene, appeared },
            ) => [target, exposureID, exposureScene, appeared]),
          );
        },
      });
      globalThis.applier = new applierModule.UiOpApplier(shadow, {
        onFlush: () => exposureServices.afterFlush(),
        onListen: (...given) => exposureServices.listenerChanged(...given),
        onElement: (id) => exposureServices.elementChanged(id),
        onAttribute: (...given) => exposureServices.attributeChanged(...given),
      });
    }, DIST);
    const port = { x: 0, y: 0, width: 400, height: 300 };
    this.applierPage.encoder.create(0, 'box').create(1, 'box').setRoot(0)
      .insert(0, 1).setLayout(0, port).setStyle(1, 'overflow-y', 'scroll')
      .setLayout(1, port, LAYOUT_SCROLL_EXTENT, [400, 1000]);
  }

  /** A node of 100 by 100 at `y` of the content. */
  box(
    id: number,
    y: number,
    attributes: { [name: string]: string } = {},
  ): void {
    const { encoder } = this.applierPage;
    encoder.create(id, 'box').insert(1, id)
      .setLayout(id, { x: 0, y, width: 100, height: 100 });
    for (const [name, value] of Object.entries(attributes)) {
      encoder.setAttribute(id, name, value);
    }
  }

  async scroll(top: number): Promise<void> {
    await this.page.evaluate((top) => {
      applier.elementOf(1)!.scrollTop = top;
    }, top);
  }

  /**
   * Waits until as much is told as `appears` and `records` have, and expects just
   * that, the records in one batch. What is told too much and later than that is
   * found by the next call, or by `end`.
   */
  async tells(appears: Appear[], records: Record[]): Promise<void> {
    const told = await this.#told(appears.length, records.length);
    expect(told.batches).toEqual(records.length === 0 ? [] : [records]);
    expect(told.appears).toEqual(appears);
  }

  /** As `tells`, for records that come with a flush and with the frame after it, which can be two batches. */
  async tellsInParts(appears: Appear[], records: Record[]): Promise<void> {
    const told = await this.#told(appears.length, records.length);
    expect(told.batches.flat().toSorted(byNode)).toEqual(records);
    expect(told.appears).toEqual(appears);
  }

  /** The observers have run for what was done before, and have told nothing. */
  async tellsNothing(): Promise<void> {
    await this.page.evaluate(() =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() =>
          requestAnimationFrame(() => setTimeout(resolve))
        );
      })
    );
    await this.tells([], []);
  }

  /** Nothing has been told that no call expected. */
  async end(): Promise<void> {
    await this.page.waitForTimeout(SETTLE_MS);
    await this.tellsNothing();
  }

  async #told(appears: number, records: number) {
    const read = async () => {
      const told = await this.page.evaluate(() => exposureTold);
      return {
        appears: told.appears.slice(this.#appears).toSorted(byNode),
        batches: told.batches.slice(this.#batches)
          .map((batch) => batch.toSorted(byNode)),
      };
    };
    await expect.poll(async () => {
      const told = await read();
      return told.appears.length >= appears
        && told.batches.flat().length >= records;
    }).toBe(true);
    const told = await read();
    this.#appears += told.appears.length;
    this.#batches += told.batches.length;
    return told;
  }
}

const EXPOSED = { 'exposure-id': 'a', 'exposure-scene': 's' };

async function open(applierPage: ApplierPage): Promise<Exposure> {
  const exposure = new Exposure(applierPage);
  await exposure.open();
  return exposure;
}

test('a node appears and disappears as it is scrolled', async ({ applierPage }) => {
  const exposure = await open(applierPage);
  const { encoder } = applierPage;
  exposure.box(2, 0, EXPOSED);
  exposure.box(3, 600, { 'exposure-id': 'b', 'exposure-area': '50%' });
  exposure.box(4, 100);
  encoder.enableEvent(4, 'uiappear');
  // This one has neither an `exposure-id` nor a listener.
  exposure.box(5, 0);
  await applierPage.flush();
  await exposure.tells(
    [[2, 'uiappear'], [4, 'uiappear']],
    [[2, 'a', 's', true], [4, null, '', true]],
  );
  // 40 % of node 3 is in view, then 60 %, then all of it.
  await exposure.scroll(340);
  await exposure.tells(
    [[2, 'uidisappear'], [4, 'uidisappear']],
    [[2, 'a', 's', false], [4, null, '', false]],
  );
  await exposure.scroll(360);
  await exposure.tells([[3, 'uiappear']], [[3, 'b', '', true]]);
  await exposure.scroll(400);
  await exposure.tellsNothing();

  // A changed `exposure-id` ends the exposure of the old one, exposed or not.
  encoder.setAttribute(3, 'exposure-id', 'c')
    .setAttribute(2, 'exposure-id', 'd');
  await applierPage.flush();
  await exposure.tellsInParts(
    [[3, 'uiappear']],
    [[2, 'a', 's', false], [3, 'b', '', false], [3, 'c', '', true]],
  );
  await exposure.end();
});

test('the switch of the service records what is exposed', async ({ applierPage }) => {
  const exposure = await open(applierPage);
  const { page } = exposure;
  const switched = (...given: [toEnable: boolean, sendEvent: boolean][]) =>
    page.evaluate((given) => {
      for (const [toEnable, sendEvent] of given) {
        exposureServices.switchExposureService(toEnable, sendEvent);
      }
    }, given);
  exposure.box(2, 0, EXPOSED);
  exposure.box(3, 600, { 'exposure-id': 'c' });
  exposure.box(4, 100);
  applierPage.encoder.enableEvent(4, 'uiappear');
  await applierPage.flush();
  await exposure.tells(
    [[2, 'uiappear'], [4, 'uiappear']],
    [[2, 'a', 's', true], [4, null, '', true]],
  );
  await exposure.scroll(400);
  await exposure.tells(
    [[2, 'uidisappear'], [3, 'uiappear'], [4, 'uidisappear']],
    [[2, 'a', 's', false], [3, 'c', '', true], [4, null, '', false]],
  );

  // `stopExposure` fires no event of an element, and a second one records nothing.
  await switched([false, true]);
  await exposure.tells([], [[3, 'c', '', false]]);
  await switched([false, true]);
  await exposure.tellsNothing();
  // It holds back neither the events of the elements nor later records.
  await exposure.scroll(0);
  await exposure.tells(
    [[2, 'uiappear'], [3, 'uidisappear'], [4, 'uiappear']],
    [[2, 'a', 's', true], [3, 'c', '', false], [4, null, '', true]],
  );
  // `resumeExposure` records each exposed node, also after a stop that recorded none.
  const exposed: Record[] = [[2, 'a', 's', true], [4, null, '', true]];
  await switched([true, true]);
  await exposure.tells([], exposed);
  await switched([false, false], [true, true]);
  await exposure.tells([], exposed);
  await exposure.end();
});

test('a destroyed node disappears unless its flush creates it again', async ({ applierPage }) => {
  const exposure = await open(applierPage);
  const { encoder } = applierPage;
  exposure.box(2, 0, EXPOSED);
  exposure.box(4, 100);
  encoder.enableEvent(4, 'uiappear');
  await applierPage.flush();
  await exposure.tells(
    [[2, 'uiappear'], [4, 'uiappear']],
    [[2, 'a', 's', true], [4, null, '', true]],
  );
  encoder.destroy(2);
  exposure.box(2, 0, EXPOSED);
  await applierPage.flush();
  await exposure.tellsNothing();
  // Node 4 is let go of with its last listener, without a word.
  encoder.destroy(2).disableEvent(4, 'uiappear');
  await applierPage.flush();
  await exposure.tells([[2, 'uidisappear']], [[2, 'a', 's', false]]);
  await exposure.end();
});

test('the margins move the edges, and a value the observer refuses is none', async ({ applierPage }) => {
  const exposure = await open(applierPage);
  // The view ends at 300: 6 is 20 px below, which its margin reaches, and 7 is
  // as far, which its margin does not. 8 has 20 px in view.
  exposure.box(6, 320, {
    'exposure-id': 'e',
    'exposure-screen-margin-bottom': '50px',
  });
  exposure.box(7, 320, {
    'exposure-id': 'f',
    'exposure-screen-margin-bottom': '10px',
  });
  exposure.box(8, 280, {
    'exposure-id': 'g',
    'exposure-ui-margin-top': '50%',
  });
  exposure.box(9, 10, {
    'exposure-id': 'h',
    'exposure-area': '500',
    'exposure-ui-margin-top': 'npx',
  });
  await applierPage.flush();
  await exposure.tells(
    [[6, 'uiappear'], [8, 'uiappear'], [9, 'uiappear']],
    [[6, 'e', '', true], [8, 'g', '', true], [9, 'h', '', true]],
  );

  // Nothing is told once the view is gone.
  await exposure.page.evaluate(() => {
    exposureServices.dispose();
  });
  await exposure.scroll(600);
  await exposure.end();
});

cardTest.describe('the background script of a card', () => {
  cardTest.use(desktop);

  cardTest(
    'hears once that a row comes into sight and once that it leaves',
    async ({ page, card }) => {
      const heard: string[] = [];
      page.on('console', (message) => {
        if (/component-(?:1|10)$/.test(message.text())) {
          heard.push(message.text());
        }
      });
      await card.show('api-exposure-custom-event-handler');
      const LIST = '.list';
      const first = ['custom-appear component-1'];
      await expect.poll(() => heard).toEqual(first);
      await card.scroll(LIST, { top: 10_000 });
      await expect.poll(() => heard.toSorted()).toEqual([
        ...first,
        'custom-appear component-10',
        'custom-disappear component-1',
      ]);
      heard.length = 0;
      await card.scroll(LIST, { top: 0 });
      await expect.poll(() => heard.toSorted())
        .toEqual([...first, 'custom-disappear component-10']);
    },
  );

  cardTest(
    'hears nothing of a row below the fold until it is scrolled to',
    async ({ card }) => {
      await card.show('api-exposure-no-fake-disappear');
      const target = card.element('#target');
      // The row in sight has appeared, in the same batch as any other would.
      await expect(card.element('#control'))
        .toHaveCSS('background-color', 'rgb(0, 128, 0)');
      await expect(target).toHaveCSS('background-color', 'rgb(0, 128, 0)');
      await card.scroll('[part="page"] > *', { top: 10_000 });
      await expect(target).toHaveCSS('background-color', 'rgb(255, 0, 0)');
    },
  );
});
