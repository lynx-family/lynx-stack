// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { expect, test } from '@lynx-js/playwright-fixtures';
import type { Locator, Page } from '@playwright/test';

interface ScrollInfo {
  scrollX: number;
  scrollY: number;
  scrollRange: number;
  maxScrollOffset: number;
  scrollLeft: number;
  scrollTop: number;
  scrollWidth: number;
  scrollHeight: number;
}

const goto = async (page: Page, fixtureName: string) => {
  await page.goto(`/tests/fixtures/${fixtureName}.html`, {
    waitUntil: 'load',
  });
  await page.evaluate(async () => {
    await document.fonts.ready;
    await customElements.whenDefined('scroll-view');
  });
};

const readScrollInfo = (target: Locator) =>
  target.evaluate((element) =>
    (element as HTMLElement & { getScrollInfo(): ScrollInfo }).getScrollInfo()
  );

test.describe('scroll-view getScrollInfo', () => {
  test.beforeEach(async ({ page }) => {
    await goto(page, 'scroll-view/get-scroll-info');
  });

  test('reports vertical scroll offsets, dimensions, and scrollRange', async ({ page }) => {
    const vertical = page.locator('#vertical');

    expect(await readScrollInfo(vertical)).toEqual({
      scrollX: 0,
      scrollY: 0,
      scrollRange: 300,
      maxScrollOffset: 300,
      scrollLeft: 0,
      scrollTop: 0,
      scrollWidth: 200,
      scrollHeight: 450,
    });

    await vertical.evaluate((el) => {
      el.scrollTop = 120;
    });

    expect(await readScrollInfo(vertical)).toEqual({
      scrollX: 0,
      scrollY: 120,
      scrollRange: 300,
      maxScrollOffset: 300,
      scrollLeft: 0,
      scrollTop: 120,
      scrollWidth: 200,
      scrollHeight: 450,
    });
  });

  test('reports horizontal scrollRange for scroll-x and scroll-orientation=horizontal', async ({ page }) => {
    for (const selector of ['#horizontal-attr', '#horizontal-orientation']) {
      const target = page.locator(selector);

      await target.evaluate((el) => {
        el.scrollLeft = 90;
      });

      expect(await readScrollInfo(target)).toEqual({
        scrollX: 90,
        scrollY: 0,
        scrollRange: 300,
        maxScrollOffset: 300,
        scrollLeft: 90,
        scrollTop: 0,
        scrollWidth: 500,
        scrollHeight: 150,
      });
    }
  });

  test('reports both axes for scroll-orientation=both', async ({ page }) => {
    const both = page.locator('#both');

    await both.evaluate((el) => {
      el.scrollLeft = 75;
      el.scrollTop = 60;
    });

    expect(await readScrollInfo(both)).toEqual({
      scrollX: 75,
      scrollY: 60,
      scrollRange: 250,
      maxScrollOffset: 250,
      scrollLeft: 75,
      scrollTop: 60,
      scrollWidth: 600,
      scrollHeight: 400,
    });
  });

  test('clamps scrollRange to 0 when content does not overflow and ignores scroll-x=false', async ({ page }) => {
    expect(await readScrollInfo(page.locator('#non-overflowing'))).toEqual({
      scrollX: 0,
      scrollY: 0,
      scrollRange: 0,
      maxScrollOffset: 0,
      scrollLeft: 0,
      scrollTop: 0,
      scrollWidth: 200,
      scrollHeight: 150,
    });

    expect(await readScrollInfo(page.locator('#scroll-x-false'))).toEqual({
      scrollX: 0,
      scrollY: 0,
      scrollRange: 300,
      maxScrollOffset: 300,
      scrollLeft: 0,
      scrollTop: 0,
      scrollWidth: 200,
      scrollHeight: 450,
    });
  });

  test('matches CSS precedence when scroll-orientation=vertical is combined with scroll-x', async ({ page }) => {
    const mixed = page.locator('#mixed-vertical-scroll-x');

    await mixed.evaluate((el) => {
      el.scrollLeft = 80;
    });

    expect(await readScrollInfo(mixed)).toEqual({
      scrollX: 80,
      scrollY: 0,
      scrollRange: 300,
      maxScrollOffset: 300,
      scrollLeft: 80,
      scrollTop: 0,
      scrollWidth: 500,
      scrollHeight: 150,
    });
  });

  test('reflects dynamic orientation, content size changes, and scroll event reads', async ({ page }) => {
    const target = page.locator('#vertical');

    expect(await readScrollInfo(target)).toEqual({
      scrollX: 0,
      scrollY: 0,
      scrollRange: 300,
      maxScrollOffset: 300,
      scrollLeft: 0,
      scrollTop: 0,
      scrollWidth: 200,
      scrollHeight: 450,
    });

    const scrollEventInfo = await target.evaluate(
      (element) =>
        new Promise<ScrollInfo>((resolve) => {
          const scrollView = element as HTMLElement & {
            getScrollInfo(): ScrollInfo;
          };
          scrollView.addEventListener(
            'scroll',
            () => resolve(scrollView.getScrollInfo()),
            { once: true },
          );
          scrollView.scrollTop = 100;
        }),
    );

    expect(scrollEventInfo).toEqual({
      scrollX: 0,
      scrollY: 100,
      scrollRange: 300,
      maxScrollOffset: 300,
      scrollLeft: 0,
      scrollTop: 100,
      scrollWidth: 200,
      scrollHeight: 450,
    });

    await target.evaluate((element) => {
      element.removeAttribute('scroll-y');
      element.setAttribute('scroll-orientation', 'horizontal');
      const child = element.firstElementChild as HTMLElement;
      child.style.width = '560px';
      child.style.height = '100%';
      element.scrollLeft = 110;
    });

    expect(await readScrollInfo(target)).toEqual({
      scrollX: 110,
      scrollY: 0,
      scrollRange: 360,
      maxScrollOffset: 360,
      scrollLeft: 110,
      scrollTop: 0,
      scrollWidth: 560,
      scrollHeight: 150,
    });
  });
});
