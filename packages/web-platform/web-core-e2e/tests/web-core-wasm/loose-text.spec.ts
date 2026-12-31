// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Texts whose characters the browser sets by itself (`SetLooseText`), each against
// a twin whose lines the engine places (`SetText`): the card
// `web-core-wasm-loose-text` has every text in both forms. Compared are the
// characters, the start, the width, the top and the baseline of each line, the
// target of a click and what a selection is in the source of the text.
//
// A line may start and end 0.5 px from where the engine put it. Its top and its
// baseline may be 1.5 px from there, because Chrome puts a baseline on a whole
// pixel (`docs/ui-ops.md` of `web-core-wasm`).
//
// The marks that measure are put in a copy of the text, so that nothing the
// runtime owns is changed.

import type { Locator, Page } from '@playwright/test';

import { expect } from '../../fixtures.js';
import { cases } from '../reactlynx/web-core-wasm-loose-text/cases.js';
import { test as base } from './support/engine-tap.js';
import { EngineTree } from './support/flushes.js';
import { desktop, type Point } from './support/input.js';
import { openRuntimePage } from './support/runtime-page.js';
import { addView } from './support/view.js';

const ALONG = 0.5;
const ACROSS = 1.5;

/** One line of a loose text as it is drawn, against the padding box of its element. */
interface DrawnLine {
  text: string;
  /** The number of the line, those without a character counted. */
  at: number;
  left: number;
  width: number;
  top: number;
  baseline: number;
}

interface DrawnText {
  text: string;
  breaks: number;
  /** The elements a text of the other form has. */
  runs: number;
  /** The width of the elements at the ends of lines, together. */
  ends: number;
  lines: DrawnLine[];
}

/** Every loose text of the card, in the order of `cases`. */
const drawnTexts = (view: Locator): Promise<DrawnText[]> =>
  view.locator('[id^="loose-"]').evaluateAll((texts) =>
    texts.map((text) => {
      const copy = text.cloneNode(true) as Element;
      text.after(copy);
      const style = getComputedStyle(copy);
      const box = copy.getBoundingClientRect();
      const left = box.left + Number.parseFloat(style.borderLeftWidth);
      const top = box.top + Number.parseFloat(style.borderTopWidth);
      const lines: [Text, number][][] = [[]];
      let ends = 0;
      for (const node of copy.childNodes) {
        if (node instanceof Text) {
          for (let at = 0; at < node.data.length; at += 1) {
            if (node.data[at] === '\n') lines.push([]);
            else lines.at(-1)!.push([node, at]);
          }
        } else {
          const element = node as Element;
          if (element.hasAttribute('l-break')) lines.push([]);
          ends += element.getBoundingClientRect().width;
        }
      }
      const range = document.createRange();
      // The rectangles are all read before a mark is put anywhere.
      const measured = lines.map((characters) => {
        const rects = characters.map(([node, at]) => {
          range.setStart(node, at);
          range.setEnd(node, at + 1);
          return range.getBoundingClientRect();
        });
        const from = Math.min(...rects.map(({ left }) => left));
        return {
          text: characters.map(([node, at]) => node.data[at]).join(''),
          left: from - left,
          width: Math.max(...rects.map(({ right }) => right)) - from,
        };
      });
      const drawn = lines.flatMap((characters, at) => {
        if (characters.length === 0) return [];
        const [node, offset] = characters[0]!;
        const marks = ['top', 'baseline'].map((align) => {
          const mark = document.createElement('span');
          mark.style.cssText =
            `position: static; display: inline-block; width: 0; height: 0; vertical-align: ${align}`;
          return mark;
        });
        const rest = node.splitText(offset);
        rest.before(...marks);
        const [lineTop, baseline] = marks.map((mark) =>
          mark.getBoundingClientRect().bottom - top
        );
        for (const mark of marks) mark.remove();
        node.data += rest.data;
        rest.remove();
        return [{ ...measured[at]!, at, top: lineTop!, baseline: baseline! }];
      });
      copy.remove();
      return {
        text: text.textContent!,
        breaks: text.querySelectorAll('[l-break]').length,
        runs: text.querySelectorAll('[l-text], [l-run]').length,
        ends,
        lines: drawn,
      };
    })
  );

const withoutLastSpaces = (text: string): string => text.replace(/ +$/, '');

const test = base.extend<{ view: Locator }>({
  view: async ({ page, engine: _ }, use) => {
    await openRuntimePage(page);
    const view = await addView(
      page,
      'view',
      '/dist/web-core-wasm-loose-text.web.bundle',
      'position: absolute; left: 10px; top: 20px; width: 400px; height: 500px',
    );
    await view.locator('#unselectable').waitFor({ state: 'attached' });
    await use(view);
  },
});

test.use(desktop);

test('a line the browser sets is where the engine laid it out', async ({ engine, view }) => {
  const tree = await EngineTree.of(view);
  const texts = await drawnTexts(view);
  expect(texts).toHaveLength(cases.length);
  const wrong: unknown[] = [];
  let lines = 0;
  for (const [index, { name }] of cases.entries()) {
    const loose = tree.find('id', `loose-${index}`);
    const strict = tree.find('id', `strict-${index}`);
    expect([loose.lines, strict.loose], name).toEqual([undefined, undefined]);
    for (const side of ['width', 'height'] as const) {
      expect(Math.abs(loose.box[side] - strict.box[side]), name)
        .toBeLessThanOrEqual(1 / 64);
    }
    const drawn = texts[index]!;
    expect({ ...drawn, lines: undefined }, name)
      .toEqual({ ...loose.loose, runs: 0, ends: 0, lines: undefined });
    const laidOut = strict.lines!;
    expect(drawn.lines.length, name).toBe(laidOut.length);
    drawn.lines.forEach((line, at) => {
      const { runs, baseline } = laidOut[at]!;
      const text = runs.map((run) => run.text).join('');
      expect(withoutLastSpaces(line.text), name).toBe(withoutLastSpaces(text));
      lines += 1;
      const differs = {
        left: Math.abs(line.left - runs[0]!.x),
        // Hanging spaces are characters of the one form alone.
        width: line.text === text
          ? Math.abs(
            line.width - runs.reduce((sum, { width }) => sum + width, 0),
          )
          : 0,
        top: Math.abs(
          line.top - loose.paddingTop - line.at * laidOut[0]!.height,
        ),
        baseline: Math.abs(line.baseline - baseline),
      };
      // Also wrong for a `NaN`.
      if (
        !(differs.left <= ALONG && differs.width <= ALONG
          && differs.top <= ACROSS && differs.baseline <= ACROSS)
      ) wrong.push({ name, line, differs });
    });
  }
  expect(wrong).toEqual([]);
  expect(lines).toBeGreaterThan(200);
  await engine.end();
});

/** The text of two sources, which both forms have as `<form>-<TWO>`. */
const TWO = cases.findIndex(({ name }) =>
  name === 'Noto 16, start, two sources'
);
const SOURCE = cases[TWO]!.texts.join('');

/** Scrolls the text into the view and answers its box. */
async function boxOf(view: Locator, id: string) {
  const text = view.locator(`#${id}`);
  await text.evaluate((element) => {
    element.scrollIntoView({ block: 'center' });
  });
  return (await text.boundingBox())!;
}

for (const form of ['strict', 'loose']) {
  test(`a click on a ${form} text and beside its characters has the text as target`, async ({ page, engine, view }) => {
    const id = `${form}-${TWO}`;
    const { x, y, width, height } = await boxOf(view, id);
    const target = (await EngineTree.of(view)).find('id', id).id;
    const points: Point[] = [
      { x: 8, y: 8 },
      { x: 120, y: 8 },
      { x: 20, y: height - 8 },
      { x: width - 2, y: 8 },
    ];
    const targets = async () =>
      (await engine.sent(view, 'event')).filter(({ name }) => name === 'tap')
        .map((event) => event['target']);
    for (const [clicked, point] of points.entries()) {
      await page.mouse.click(
        Math.round(x + point.x),
        Math.round(y + point.y),
      );
      await expect.poll(targets)
        .toEqual(Array.from({ length: clicked + 1 }, () => target));
    }
  });
}

/** Drags the mouse along the first line of a text, and answers what is then selected. */
async function dragOver(
  page: Page,
  view: Locator,
  id: string,
): Promise<string> {
  const box = await boxOf(view, id);
  const y = Math.round(box.y + 8);
  const x = Math.round(box.x + 2);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 68, y, { steps: 2 });
  await page.mouse.up();
  return page.evaluate(() => getSelection()!.toString());
}

for (const form of ['strict', 'loose']) {
  test(`a drag selects in a ${form} text with text-selection`, async ({ page, view }) => {
    const selected = await dragOver(page, view, `${form}-${TWO}`);
    expect(selected.length).toBeGreaterThan(3);
    expect(SOURCE.startsWith(selected)).toBe(true);
  });
}

test('a drag selects nothing in a text without text-selection', async ({ page, view }) => {
  expect(await dragOver(page, view, 'unselectable')).toBe('');
});

test('the same characters selected in both forms are the same units of the source', async ({ engine, view }) => {
  // The texts that wrap or break at the same place in a box of one width.
  const compared = [...cases.entries()].filter(([, { name }]) =>
    name.startsWith('Noto 16') && !/fit|one line|wider/.test(name)
  );
  expect(compared).toHaveLength(21);
  const ids = compared.flatMap(([at]) => [`loose-${at}`, `strict-${at}`]);
  await view.evaluate(async ({ shadowRoot }, ids) => {
    const selection = document.getSelection()!;
    /** Selects, and waits until the page has told the engine of it. */
    const select = async (
      anchor: [Text, number],
      focus: [Text, number],
    ): Promise<void> => {
      const { sent } = engineCards[0]!;
      const told = () =>
        sent.filter(({ type, selected }) =>
          type === 'selection' && selected !== undefined
        ).length;
      const before = told();
      selection.setBaseAndExtent(...anchor, ...focus);
      while (told() === before) {
        await new Promise((resolve) => setTimeout(resolve));
      }
    };
    for (const id of ids) {
      const walker = document.createTreeWalker(
        shadowRoot!.getElementById(id)!,
        NodeFilter.SHOW_TEXT,
      );
      const nodes: Text[] = [];
      while (walker.nextNode()) {
        const node = walker.currentNode as Text;
        if (node.data.trim() !== '') nodes.push(node);
      }
      const [first, last] = [nodes[0]!, nodes.at(-1)!];
      const second = first.data.search(/\S/) + 1;
      // From the second character to before the last one, and backwards from the end.
      await select([first, second], [last, last.data.length - 1]);
      await select([last, last.data.length], [first, second]);
    }
    selection.removeAllRanges();
  }, ids);

  interface Selected {
    id: string;
    start: number;
    end: number;
    direction: string;
  }
  /** The selections of each text, without those that end one. */
  const selections = async () => {
    const made = await engine.run<Selected[]>('globalThis.selections', view);
    return ids.map((id) =>
      made.filter((one) => one.id === id && one.start !== -1)
        .map(({ id: _, ...selected }) => selected)
    );
  };
  await expect.poll(async () =>
    (await selections()).map(({ length }) => length)
  )
    .toEqual(ids.map(() => 2));
  const made = await selections();
  compared.forEach(([, { name }], at) => {
    const [loose, strict] = [made[at * 2]!, made[at * 2 + 1]!];
    expect(loose, name).toEqual(strict);
    expect(loose[0], name).not.toEqual(loose[1]);
  });
});
