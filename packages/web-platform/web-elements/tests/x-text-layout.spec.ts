// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { expect, test } from '@lynx-js/playwright-fixtures';
import type { Page } from '@playwright/test';

const goto = async (page: Page) => {
  await page.goto('/tests/fixtures/x-text/event-layout.html', {
    waitUntil: 'load',
  });
  await page.evaluate(() => document.fonts.ready);
};

/**
 * Mounts an x-text with exactly one 4-letters word per line, and returns the
 * details of all the layout events after a structured clone, which is what
 * happens to them when they are posted to the background thread.
 */
const collectLayoutDetails = (
  page: Page,
  { attributes = {}, html, style = '' }: {
    attributes?: Record<string, string>;
    html: string;
    style?: string;
  },
) =>
  page.evaluate(async ({ attributes, html, style }) => {
    const text = document.createElement('x-text');
    text.setAttribute(
      'style',
      `box-sizing: content-box; width: 5ch; font: 20px monospace; ${style}`,
    );
    for (const [name, value] of Object.entries(attributes)) {
      text.setAttribute(name, value);
    }
    text.innerHTML = html;
    const details: unknown[] = [];
    text.addEventListener('layout', (event) => {
      details.push(structuredClone((event as CustomEvent).detail));
    });
    document.querySelector('#container')!.append(text);
    await new Promise((resolve) => setTimeout(resolve, 100));
    return details;
  }, { attributes, html, style });

const line = (start: number, end: number, ellipsisCount = 0) => ({
  start,
  end,
  ellipsisCount,
});

test.describe('x-text layout event', () => {
  test.beforeEach(async ({ page }) => {
    await goto(page);
  });

  test('sends all the lines of a single text node', async ({ page }) => {
    expect(
      await collectLayoutDetails(page, { html: 'aaaa bbbb cccc' }),
    ).toEqual([
      { lineCount: 3, lines: [line(0, 4), line(5, 9), line(10, 14)] },
    ]);
  });

  test('sends all the lines of multiple text nodes', async ({ page }) => {
    expect(
      await collectLayoutDetails(page, {
        html:
          '<raw-text text="aaaa bbbb "></raw-text><inline-text><raw-text text="cccc dddd"></raw-text></inline-text>',
      }),
    ).toMatchObject([{ lineCount: 4, lines: { length: 4 } }]);
  });

  test('sends all the lines with padding', async ({ page }) => {
    expect(
      await collectLayoutDetails(page, {
        html: 'aaaa bbbb cccc',
        style: 'padding: 10px;',
      }),
    ).toEqual([
      { lineCount: 3, lines: [line(0, 4), line(5, 9), line(10, 14)] },
    ]);
  });

  test('sends an empty list for an empty text', async ({ page }) => {
    expect(await collectLayoutDetails(page, { html: '' })).toEqual([
      { lineCount: 0, lines: [] },
    ]);
  });

  test('does not send the lines exceeding text-maxline', async ({ page }) => {
    expect(
      await collectLayoutDetails(page, {
        attributes: { 'text-maxline': '2' },
        html: 'aaaa bbbb cccc',
      }),
    ).toEqual([{ lineCount: 2, lines: [line(0, 4), line(5, 9)] }]);
  });

  test('sends the ellipsisCount of text-maxline', async ({ page }) => {
    const details = await collectLayoutDetails(page, {
      attributes: { 'text-maxline': '2', 'tail-color-convert': 'false' },
      html: 'aaaa bbbb cccc',
    });
    expect(details.at(-1)).toEqual({
      lineCount: 2,
      lines: [line(0, 4), line(5, 9, 3)],
    });
  });

  test('sends the ellipsisCount of inline-truncation', async ({ page }) => {
    const details = await collectLayoutDetails(page, {
      attributes: { 'text-maxline': '2' },
      html:
        '<raw-text text="aaaa bbbb cccc"></raw-text><inline-truncation><x-view style="width: 2ch; height: 10px"></x-view></inline-truncation>',
    });
    expect(details.at(-1)).toEqual({
      lineCount: 2,
      lines: [line(0, 4), line(5, 9, 2)],
    });
  });

  test('sends the ellipsisCount of text-maxlength', async ({ page }) => {
    const details = await collectLayoutDetails(page, {
      attributes: { 'text-maxlength': '7' },
      html: 'aaaa bbbb cccc',
    });
    expect(details.at(-1)).toEqual({
      lineCount: 2,
      lines: [line(0, 4), line(5, 9, 2)],
    });
  });

  test('does not measure when the event is not enabled', async ({ page }) => {
    const measured = await page.evaluate(async () => {
      let measured = false;
      const { getClientRects } = Range.prototype;
      Range.prototype.getClientRects = function() {
        measured = true;
        return getClientRects.call(this);
      };
      const text = document.createElement('x-text');
      text.textContent = 'aaaa bbbb cccc';
      document.querySelector('#container')!.append(text);
      await new Promise((resolve) => setTimeout(resolve, 100));
      return measured;
    });
    expect(measured).toBe(false);
  });
});
