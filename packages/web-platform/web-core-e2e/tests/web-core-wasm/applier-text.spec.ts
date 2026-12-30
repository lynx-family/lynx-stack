// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Where the browser draws a text the UI-op applier was given: the first glyph of
// each run at its `x`, each alphabetic baseline at the `baseline` of its line for
// fonts with different ascents, the box of a run as wide as the engine's advance
// and as tall as its line, the element under the pointer, what is selected, and
// that nothing of the page around the view reaches a glyph. The nodes a text has are
// tested in Node (`tests/runtime/applier.test.ts` of `web-core-wasm`).
//
// The x of a glyph is the left edge of a `Range` over it, which is the pen position
// where its advance starts. A baseline is read from a probe appended to the run: an
// `inline-block` without line boxes has its baseline at its bottom margin edge, so
// the bottom of the probe is the baseline of the run.

import type { Line } from '../../../web-core-wasm/tests/support/encoder.ts';
import { expect } from '../../fixtures.js';
import { type ApplierPage, test, VIEW } from './support/applier-page.js';

/** The browser keeps a length of its layout in this unit. */
const LAYOUT_UNIT = 1 / 64;
/** How far a glyph may be from where the engine has it, in px. */
const GLYPH = 0.5;

/** Expects each of `actual` within `tolerance` of `expected`. */
function expectNear(
  actual: readonly number[],
  expected: readonly number[],
  tolerance: number,
  what: string,
): void {
  const far = actual.length !== expected.length
    || actual.some((value, i) =>
      !(Math.abs(value - expected[i]!) <= tolerance)
    );
  expect(far, `${what}: ${actual.join()} and ${expected.join()}`).toBe(false);
}

// The host has a border of 2 px and a padding of 10 px, and an inline picture.
const HOST = { x: 50, y: 300, width: 600, height: 150 };
const BORDER = 2;
const PADDING = 10;
/** The padding box of the host, which has the lines. */
const INSIDE = {
  left: HOST.x + BORDER,
  top: HOST.y + BORDER,
  width: HOST.width - 2 * BORDER,
  height: HOST.height - 2 * BORDER,
};

/** The text host 1 with the picture 2 in it. */
async function openHost(applierPage: ApplierPage): Promise<void> {
  await applierPage.makeApplier();
  applierPage.encoder.create(0, 'box').setRoot(0).setLayout(0, VIEW)
    .create(1, 'text').create(2, 'picture').insert(0, 1).insert(1, 2)
    .setLayout(1, {
      ...HOST,
      padding: [PADDING, PADDING, PADDING, PADDING],
      border: [BORDER, BORDER, BORDER, BORDER],
    })
    .setLayout(2, { x: 300, y: 20, width: 24, height: 24 });
}

interface MeasuredRun {
  x: number;
  baseline: number;
  /** Left, top, width and height. */
  box: [number, number, number, number];
  /** Whether the run is the element at its middle. */
  hit: boolean;
}

/** The runs of the text from the padding box of the host, in the order of the document. */
function measureRuns({ page }: ApplierPage): Promise<MeasuredRun[]> {
  return page.evaluate(
    ({ left, top }) =>
      [...applier.elementOf(1)!.querySelectorAll<HTMLElement>('[l-run]')].map(
        (run) => {
          const glyph = document.createRange();
          glyph.setStart(run.firstChild!, 0);
          glyph.setEnd(run.firstChild!, 1);
          const x = glyph.getBoundingClientRect().left - left;
          const probe = document.createElement('span');
          probe.style.cssText =
            'position: static; display: inline-block; width: 0; height: 0; vertical-align: baseline';
          run.append(probe);
          const baseline = probe.getBoundingClientRect().bottom - top;
          probe.remove();
          const box = run.getBoundingClientRect();
          return {
            x,
            baseline,
            box: [box.left - left, box.top - top, box.width, box.height],
            hit: shadow.elementFromPoint(
              box.left + box.width / 2,
              box.top + box.height / 2,
            ) === run,
          };
        },
      ),
    INSIDE,
  );
}

/** The runs `measureRuns` finds are those of `lines`. */
function expectRuns(measured: MeasuredRun[], lines: Line[]): void {
  const wanted = lines.flatMap(({ baseline, height, runs }) =>
    runs.map(({ x, width }) => ({ x, width, baseline, height: height! }))
  );
  expect(measured).toHaveLength(wanted.length);
  measured.forEach(({ x, baseline, box: [left, , width, height] }, i) => {
    const want = wanted[i]!;
    expectNear(
      [x, baseline],
      [want.x, want.baseline],
      GLYPH,
      `run ${i}: the first glyph and the baseline`,
    );
    expectNear(
      [left, width, height],
      [want.x, want.width, want.height],
      LAYOUT_UNIT,
      `run ${i}: the left edge, the width and the height`,
    );
  });
}

const LINES: Line[] = [
  {
    baseline: 40,
    height: 48,
    runs: [
      {
        x: 0,
        width: 70,
        text: 'Hello ',
        style: 'font: 24px serif; color: rgb(0, 0, 0)',
      },
      { x: 73.5, width: 60, text: 'world', style: 'font: 18px monospace' },
      { x: 200.3, width: 80, text: 'Zap', style: 'font: 20px Tall' },
    ],
  },
  {
    baseline: 100.75,
    height: 37.5,
    runs: [
      { x: 5.25, width: 90, text: 'Big', style: 'font: 30px sans-serif' },
      { x: 150, width: 50, text: 'mono', style: 'font: 12px Pixel' },
    ],
  },
];

test('the runs of a line are where the engine has them', async ({ applierPage }) => {
  const { encoder, page } = applierPage;
  await openHost(applierPage);
  encoder.setText(1, LINES);
  await applierPage.flush();
  expect(await applierPage.rect(2)).toEqual([
    HOST.x + BORDER + 300,
    HOST.y + BORDER + 20,
    24,
    24,
  ]);

  const runs = await measureRuns(applierPage);
  expectRuns(runs, LINES);
  expect(runs.map(({ hit }) => hit)).toEqual(runs.map(() => true));
  const ascents = runs.map(({ baseline, box: [, top] }) =>
    Math.round((baseline - top) * 4)
  );
  expect(new Set(ascents).size, `the ascents ${ascents.join()} of the fonts`)
    .toBeGreaterThanOrEqual(3);

  // The layer is as large as the padding box, and the box of a line is the one of its runs.
  const { layer, lines } = await page.evaluate(() => {
    const layer = applier.elementOf(1)!.firstElementChild!;
    const edges = (element: Element) => {
      const { left, top, right, bottom } = element.getBoundingClientRect();
      return [left, top, right, bottom] as const;
    };
    const { left, top, width, height } = layer.getBoundingClientRect();
    return {
      layer: [left, top, width, height],
      lines: [...layer.children].map((line) => ({
        line: edges(line),
        runs: [...line.children].map(edges),
      })),
    };
  });
  expectNear(
    layer,
    [INSIDE.left, INSIDE.top, INSIDE.width, INSIDE.height],
    LAYOUT_UNIT,
    'the layer',
  );
  expect(lines).toHaveLength(LINES.length);
  lines.forEach(({ line, runs }, i) => {
    const side = (at: number) => runs.map((run) => run[at]!);
    expectNear(
      line,
      [
        Math.min(...side(0)),
        Math.min(...side(1)),
        Math.max(...side(2)),
        Math.max(...side(3)),
      ],
      LAYOUT_UNIT,
      `line ${i}`,
    );
  });
});

test('the runs of a text can be selected unless the engine says otherwise', async ({ applierPage }) => {
  const { encoder, page } = applierPage;
  await openHost(applierPage);
  const run = page.locator('[l-run]').first();
  encoder.setText(1, LINES).setStyle(1, 'user-select', 'none');
  await applierPage.flush();
  await expect(run).toHaveCSS('user-select', 'none');
  encoder.removeStyle(1, 'user-select');
  await applierPage.flush();
  await expect(run).toHaveCSS('user-select', 'text');
});

test('a run has nothing of the page around the view', async ({ applierPage }) => {
  await openHost(applierPage);
  applierPage.encoder.setText(1, LINES);
  await applierPage.flush();
  const changed = await applierPage.page.evaluate(() => {
    const run = applier.elementOf(1)!.querySelector('[l-run]')!;
    const read = (): Record<string, string> => {
      const style = getComputedStyle(run);
      const { left, top, width, height } = run.getBoundingClientRect();
      return {
        ...Object.fromEntries(
          [...style].map((name) => [name, style.getPropertyValue(name)]),
        ),
        '-webkit-text-stroke-width': style.webkitTextStrokeWidth,
        box: [left, top, width, height].join(),
      };
    };
    const before = read();
    document.getElementById('host')!.style.cssText =
      'color: rgb(200, 0, 0); font: italic 700 40px/3 monospace; font-variant-caps: small-caps; font-kerning: none; font-feature-settings: "liga" 0; font-variation-settings: "wght" 900; letter-spacing: 5px; word-spacing: 7px; text-transform: uppercase; text-shadow: 1px 1px red; text-indent: 9px; text-align: right; direction: rtl; -webkit-text-stroke: 2px blue; -webkit-text-fill-color: blue; text-emphasis: dot; text-rendering: optimizeSpeed; tab-size: 3; white-space: pre-wrap; visibility: hidden; cursor: wait; pointer-events: none';
    const after = read();
    return Object.keys(before)
      .filter((name) => before[name] !== after[name])
      .map((name) => `${name}: ${after[name]}, not ${before[name]}`);
  });
  expect(changed).toEqual([]);
});

// Such a line is the run itself. The strut the lines share scrolls nothing around
// the text, and a line may be less tall than a glyph.
test('a line of one run is where the engine has it', async ({ applierPage }) => {
  const { encoder, page } = applierPage;
  await openHost(applierPage);
  const line = (
    [baseline, height]: [number, number],
    [x, width]: [number, number],
    text: string,
    style: string,
  ): Line => ({ baseline, height, runs: [{ x, width, text, style }] });
  const lines = [
    line([40.25, 48], [3.5, 60], 'Zap', 'font: 20px Tall'),
    line([70, 18], [0, 50], 'mono', 'font: 12px Pixel'),
    line([60, 0.5], [200, 30], 'flat', 'font: 16px serif'),
    line([90, 20], [7, 30], 'pass', 'font: 16px serif; pointer-events: none'),
  ];
  encoder.setText(1, lines).setStyle(1, 'overflow', 'visible');
  await applierPage.flush();
  const runs = await measureRuns(applierPage);
  expectRuns(runs, lines);
  // The third is half a pixel tall, too little to point at.
  expect([0, 1, 3].map((i) => runs[i]!.hit)).toEqual([true, true, false]);

  const { words, copied, extent, inner } = await page.evaluate(() => {
    const host = applier.elementOf(1)!;
    const layer = host.firstElementChild as HTMLElement;
    const range = document.createRange();
    range.selectNodeContents(layer);
    const selection = getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    return {
      words: layer.innerText,
      copied: selection.toString(),
      extent: [host.scrollWidth, host.scrollHeight],
      inner: [host.clientWidth, host.clientHeight],
    };
  });
  expect(words.split(/\n+/)).toEqual(['Zap', 'mono', 'flat', 'pass']);
  expect(copied.replace(/\n+/g, '')).toBe('Zapmonoflatpass');
  expect(extent).toEqual(inner);
});

test('a pointer passes through a run whose style says so and hits the next', async ({ applierPage }) => {
  await openHost(applierPage);
  const style = 'font: 16px serif';
  applierPage.encoder.setText(1, [{
    baseline: 20,
    height: 20,
    runs: [
      {
        x: 0,
        width: 40,
        text: 'pass',
        style: `${style}; pointer-events: none`,
      },
      { x: 40, width: 40, text: 'hit', style },
    ],
  }]);
  await applierPage.flush();
  expect((await measureRuns(applierPage)).map(({ hit }) => hit))
    .toEqual([false, true]);
});

test('an inline element is around its runs, which stay where they are', async ({ applierPage }) => {
  const { encoder, page } = applierPage;
  await openHost(applierPage);
  const run = (x: number, width: number, text: string, inline?: number) => ({
    x,
    width,
    text,
    style: 'font: 16px serif',
    contentHeight: 18,
    ...(inline !== undefined && { inline }),
  });
  // 4 is in 3, which goes over two lines.
  encoder.create(3, 'inline').setInline(3, 1)
    .create(4, 'inline').setInline(4, 3)
    .setText(1, [
      {
        baseline: 30,
        height: 40,
        runs: [
          run(0, 30, 'a'),
          run(32, 40, 'b', 3),
          run(75, 20, 'c', 4),
          run(95, 20, 'd', 3),
        ],
      },
      { baseline: 70, height: 40, runs: [run(0, 10, 'e', 3)] },
    ]);
  await applierPage.flush();
  const boxes = (await measureRuns(applierPage)).map(({ box }) => box);
  expectNear(
    boxes.flatMap(([left, , width, height]) => [left, width, height]),
    [[0, 30], [32, 40], [75, 20], [95, 20], [0, 10]].flatMap(
      ([left, width]) => [left!, width!, 40],
    ),
    LAYOUT_UNIT,
    'the left edges, widths and heights of the runs',
  );
  const lineTop = boxes[0]![1];
  expectNear(
    [boxes[1]![1]],
    [lineTop],
    LAYOUT_UNIT,
    'the top of a run in an inline element and of one outside',
  );
  /** The box of an inline element from the padding box of the host. */
  const inlineBox = async (id: number) => {
    const [left, top, width, height] = await applierPage.rect(id);
    return [left - INSIDE.left, top - INSIDE.top, width, height];
  };
  // From its first run to its last, as tall as its font and centred in the line.
  expectNear(
    await inlineBox(3),
    [32, lineTop + (40 - 18) / 2, 83, 18],
    LAYOUT_UNIT,
    'the outer element',
  );
  const [left, , width] = await inlineBox(4);
  expectNear([left!, width!], [75, 20], LAYOUT_UNIT, 'the element in it');
  expect(
    await page.evaluate(() => {
      const outer = applier.elementOf(3)!;
      return [outer.textContent, getComputedStyle(outer).userSelect];
    }),
  ).toEqual(['bcd', 'text']);

  // A run takes the pointer as its text does, one in an inline element by its own style.
  encoder.setStyle(1, 'pointer-events', 'none');
  await applierPage.flush();
  expect(
    await page.locator('[l-run]').evaluateAll((runs) =>
      runs.map((run) => getComputedStyle(run).pointerEvents)
    ),
  ).toEqual(['none', 'auto', 'auto', 'auto', 'auto']);

  // The element of a truncation marker comes with a later text.
  encoder.create(5, 'inline').setInline(5, 1).setText(1, [{
    baseline: 30,
    height: 40,
    runs: [run(0, 30, 'a'), run(30, 40, 'more', 5)],
  }]);
  await applierPage.flush();
  expectNear([(await inlineBox(5))[2]!], [40], LAYOUT_UNIT, 'the marker');
});

test.describe('a loose text', () => {
  const LINE_HEIGHT = 30;
  /** The right edge of the content box, where `text-align: end` ends a line. */
  const END = HOST.x + HOST.width - BORDER - PADDING;
  /** The rectangle of a glyph is less exact than that of a box. */
  const GLYPH_EDGE = 1 / 32;

  async function openLoose(applierPage: ApplierPage): Promise<void> {
    await openHost(applierPage);
    applierPage.encoder.setStyle(1, 'font-family', 'Pixel')
      .setStyle(1, 'font-size', '20px')
      .setStyle(1, 'line-height', `${LINE_HEIGHT}px`)
      .setStyle(1, 'text-align', 'end');
  }

  test('has its lines at the end of the content box, a line height apart', async ({ applierPage }) => {
    const { encoder, page } = applierPage;
    await openLoose(applierPage);
    encoder.setLooseText(1, 'one\ntwo three');
    await applierPage.flush();
    const { rects, space, trim } = await page.evaluate(() => {
      const host = applier.elementOf(1)!;
      const { whiteSpace, textSpacingTrim } = getComputedStyle(
        host,
      ) as CSSStyleDeclaration & { textSpacingTrim: string };
      const range = document.createRange();
      range.selectNodeContents(host.firstChild!);
      return {
        rects: [...range.getClientRects()].map(({ right, top }) => ({
          right,
          top,
        })),
        space: whiteSpace,
        trim: textSpacingTrim,
      };
    });
    expect([space, trim]).toEqual(['pre', 'space-all']);
    const [first, last] = [rects[0]!, rects.at(-1)!];
    expectNear([first.right, last.right], [END, END], GLYPH_EDGE, 'the ends');
    expectNear(
      [last.top - first.top],
      [LINE_HEIGHT],
      LAYOUT_UNIT,
      'the distance',
    );
  });

  test('is not moved by the page around the view', async ({ applierPage }) => {
    await openLoose(applierPage);
    applierPage.encoder.setLooseText(1, 'one\ntwo three');
    await applierPage.flush();
    const [before, after] = await applierPage.page.evaluate(() => {
      const text = applier.elementOf(1)!;
      const read = () => {
        const range = document.createRange();
        range.selectNodeContents(text.firstChild!);
        const { left, top, width, height } = range.getBoundingClientRect();
        return [left, top, width, height, getComputedStyle(text).color];
      };
      const before = read();
      document.getElementById('host')!.style.cssText =
        'color: red; font: italic 700 40px/3 monospace; letter-spacing: 5px; word-spacing: 7px; text-transform: uppercase; text-indent: 9px; text-align: center; text-align-last: center; direction: rtl; font-synthesis: weight; white-space: normal';
      return [before, read()];
    });
    expect(after).toEqual(before);
  });

  test('breaks where the engine does, and holds the spaces there', async ({ applierPage }) => {
    const { encoder, page } = applierPage;
    await openLoose(applierPage);
    encoder.setLooseText(1, 'one  two\n three \nfour', [
      [3, 2, true],
      [15, 1, false],
    ]);
    await applierPage.flush();
    /** The characters that are no space by their line, and where the last ends. */
    const lines = await page.evaluate((lineHeight) => {
      const text = applier.elementOf(1)!;
      const { top } = text.getBoundingClientRect();
      const range = document.createRange();
      const lines: { text: string; right: number }[] = [];
      for (const node of text.childNodes) {
        if (!(node instanceof Text)) continue;
        for (const [i, character] of [...node.data].entries()) {
          if (character === '\n' || character === ' ') continue;
          range.setStart(node, i);
          range.setEnd(node, i + 1);
          const rect = range.getBoundingClientRect();
          const line = lines[Math.floor((rect.top - top) / lineHeight)] ??= {
            text: '',
            right: 0,
          };
          line.text += character;
          line.right = Math.max(line.right, rect.right);
        }
      }
      return lines;
    }, LINE_HEIGHT);
    expect(lines.map(({ text }) => text))
      .toEqual(['one', 'two', 'three', 'four']);
    expectNear(
      lines.map(({ right }) => right),
      [END, END, END, END],
      GLYPH_EDGE,
      'the ends of the lines',
    );
    expect(
      await page.locator('[l-break], [l-hang]').evaluateAll((ends) =>
        ends.map((end) => [
          applier.idOf(end),
          end.getBoundingClientRect().width,
          getComputedStyle(end).pointerEvents,
        ])
      ),
    ).toEqual([[1, 0, 'auto'], [1, 0, 'auto']]);
  });

  test('leaves nothing in a text with runs, and the other way round', async ({ applierPage }) => {
    const { encoder, page } = applierPage;
    await openHost(applierPage);
    /** What the host has: whether it is loose, its nodes and how it treats white space. */
    const form = () =>
      page.evaluate(() => {
        const host = applier.elementOf(1)!;
        return [
          host.hasAttribute('l-loose'),
          [...host.childNodes].map((node) =>
            node instanceof Element && node.hasAttribute('l-text')
              ? 'layer'
              : node.nodeName
          ),
          getComputedStyle(host).whiteSpace,
        ];
      });
    encoder.setLooseText(1, 'one two four', [[4, 0, true], [8, 0, true]]);
    await applierPage.flush();
    encoder.setText(1, LINES);
    await applierPage.flush();
    expect(await form()).toEqual([false, ['layer', 'IMG'], 'normal']);
    encoder.setLooseText(1, 'b');
    await applierPage.flush();
    expect(await form()).toEqual([true, ['#text', 'IMG'], 'pre']);
    encoder.setText(1, []);
    await applierPage.flush();
    expect(await form()).toEqual([false, ['IMG'], 'normal']);
  });
});
