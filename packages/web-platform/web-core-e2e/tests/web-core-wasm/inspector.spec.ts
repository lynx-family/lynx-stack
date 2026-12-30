// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The `./cdp` entry of `web-core-wasm` on a card: what it answers agrees with what
// is drawn, an edit and a highlight do on the page what they say, and a session
// goes on from one card to the next. `cdp.spec.ts` has the interface web-core's
// entry has too, and the errors and the shapes of the answers are tested in Node
// (`tests/cdp/` of `web-core-wasm`).
//
// The view has a border and a padding and does not stand at the page's origin, so
// a coordinate from the wrong corner fails.
//
// Capturing the tab takes a person's permission, for which a headless browser waits
// without an end. So `getDisplayMedia` is replaced: by a refusal, or by the stream
// of a canvas, with a `cropTo` that only records its target. The capture of a tab
// and its crop by the browser are not exercised.

import type { Locator, Page } from '@playwright/test';
import type { LynxViewElement } from '@lynx-js/web-core/client';
import type * as Cdp from '@lynx-js/web-core-wasm/cdp';

import { expect } from '../../fixtures.js';
import { DIST } from './support/applier-page.js';
import { type EngineTap, test as base } from './support/engine-tap.js';
import { addView } from './support/view.js';

declare global {
  // eslint-disable-next-line no-var
  var cdp: Cdp.LynxCDPSession;
  /** The `DOM.documentUpdated` events of the session. */
  // eslint-disable-next-line no-var
  var documentUpdates: number;
  /** What the view has told of itself. */
  // eslint-disable-next-line no-var
  var viewTold: { loads: number; errors: string[] };
  /** What the replaced `getDisplayMedia` was asked and has given. */
  // eslint-disable-next-line no-var
  var captured: {
    asked: number;
    crops: unknown[];
    /** The `visibility` of the highlight in each frame. */
    visibility: string[];
    tracks: MediaStreamTrack[];
  };
  /** Only in the engine's Worker: how many questions of an inspector it was sent. */
  // eslint-disable-next-line no-var
  var questions: number;
}

const CARD = '/dist/web-core-wasm-cdp.web.bundle';
/** The view's border and padding, which are around the card. */
const EDGE = { left: 3 + 7, top: 3 + 5 };
const OVERLAY = '[data-lynx-cdp-overlay]';
/** A Lynx element of the card, in an expression of the card's scope. */
const inCard = (id: string) =>
  `__QuerySelector(__GetPageElement(), '#${id}', {})`;

type Params = Record<string, unknown>;

class Inspected {
  readonly page: Page;
  readonly engine: EngineTap;
  readonly view: Locator;
  readonly overlay: Locator;

  constructor(page: Page, engine: EngineTap, view: Locator) {
    this.page = page;
    this.engine = engine;
    this.view = view;
    this.overlay = page.locator(OVERLAY);
  }

  async openSession(): Promise<void> {
    await this.page.evaluate(async (dist) => {
      // The modules are loaded without a bundler, so the page is told where the
      // package is that one of them imports by its name.
      const imports = document.createElement('script');
      imports.type = 'importmap';
      imports.textContent = JSON.stringify({
        imports: {
          '@lynx-js/web-core-wasm-builtins/record':
            `${dist}/../node_modules/@lynx-js/web-core-wasm-builtins/dist/record.js`,
        },
      });
      document.head.append(imports);
      const { getCDPSession }: typeof Cdp = await import(
        `${dist}/cdp/index.js`
      );
      globalThis.cdp = getCDPSession(document.getElementById('view')!);
      globalThis.documentUpdates = 0;
      cdp.on('DOM.documentUpdated', () => {
        documentUpdates += 1;
      });
    }, DIST);
  }

  send<T>(method: string, params: Params = {}): Promise<T> {
    return this.page.evaluate(
      ([method, params]) => cdp.send(method as never, params as never),
      [method, params] as const,
    ) as Promise<T>;
  }

  /** The error a method is refused with. */
  refused(method: string, params: Params = {}): Promise<string> {
    return this.page.evaluate(
      ([method, params]) =>
        cdp.send(method as never, params as never).then(
          () => 'answered',
          ({ name, code, message }) => `${name} ${code} ${message}`,
        ),
      [method, params] as const,
    );
  }

  async document(pierce = true): Promise<Cdp.CDPNode> {
    const { root } = await this.send<{ root: Cdp.CDPNode }>(
      'DOM.getDocument',
      { depth: -1, pierce },
    );
    return root;
  }

  async idOf(id: string): Promise<number> {
    const node = findNode(
      await this.document(),
      (each) => attributeOf(each, 'id') === id,
    );
    if (node === undefined) throw new Error(`the tree has no #${id}`);
    return node.nodeId;
  }

  async boxOf(nodeId: number): Promise<Cdp.BoxModel> {
    const { model } = await this.send<{ model: Cdp.BoxModel }>(
      'DOM.getBoxModel',
      { nodeId },
    );
    return model;
  }

  /** The drawn rectangle of an element from the content box of the view. */
  drawnAt(id: string): Promise<[number, number, number, number]> {
    return this.view.evaluate((view, { id, edge }) => {
      const outer = view.getBoundingClientRect();
      const { left, top, width, height } = view.shadowRoot!.getElementById(id)!
        .getBoundingClientRect();
      return [
        left - outer.left - edge.left,
        top - outer.top - edge.top,
        width,
        height,
      ];
    }, { id, edge: EDGE });
  }

  async sizeOf(id: string): Promise<number[]> {
    return (await this.drawnAt(id)).slice(2);
  }

  /** The files of the inspector's half that the engine's Worker has loaded. */
  inspectorFiles(): Promise<number> {
    return this.engine.worker.evaluate(() =>
      performance.getEntriesByType('resource')
        .filter(({ name }) => name.includes('inspector')).length
    );
  }

  /** The card gives `#box` a padding, and what comes after it in `style`. */
  async padBox(style: string): Promise<void> {
    await this.engine.run(
      `__SetInlineStyles(${
        inCard('box')
      }, 'opacity: 0.5; padding: ${style}'); __FlushElementTree()`,
      this.view,
    );
  }
}

const test = base.extend<{ inspected: Inspected }>({
  viewport: { width: 800, height: 600 },
  deviceScaleFactor: 1,
  isMobile: false,
  hasTouch: false,
  inspected: async ({ engine, page }, use) => {
    await page.goto('/');
    await page.evaluate(() => {
      globalThis.viewTold = { loads: 0, errors: [] };
      document.addEventListener('load', ({ target }) => {
        if ((target as Element).id === 'view') viewTold.loads += 1;
      }, true);
      document.addEventListener('error', (event: Event) => {
        if (!(event instanceof CustomEvent)) return;
        viewTold.errors.push(String(event.detail.error?.message));
      }, true);
    });
    const view = await addView(
      page,
      'view',
      CARD,
      'display: flex; position: absolute; left: 30px; top: 20px; width: 300px; height: 300px; border: 3px solid blue; padding: 5px 7px',
    );
    await expect.poll(() => page.evaluate(() => viewTold.loads)).toBe(1);
    await expect(view.locator('#box')).toBeVisible();
    await use(new Inspected(page, engine, view));
    expect(await page.evaluate(() => viewTold.errors)).toEqual([]);
  },
});

function findNode(
  node: Cdp.CDPNode,
  matches: (node: Cdp.CDPNode) => boolean,
): Cdp.CDPNode | undefined {
  if (matches(node)) return node;
  for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) {
    const found = findNode(child, matches);
    if (found !== undefined) return found;
  }
  return undefined;
}

function attributeOf({ attributes = [] }: Cdp.CDPNode, name: string) {
  const at = attributes.findIndex((entry, index) =>
    index % 2 === 0 && entry === name
  );
  return at === -1 ? undefined : attributes[at + 1];
}

/** Two rectangles or quads are one, but for the rounding of the browser. */
function expectSame(actual: number[], expected: number[], what: string): void {
  expect(actual, what).toHaveLength(expected.length);
  for (const [i, value] of actual.entries()) {
    expect(
      Math.abs(value - expected[i]!),
      `${what}: ${actual.join()} and ${expected.join()}`,
    ).toBeLessThan(0.01);
  }
}

const rectangle = (quad: readonly number[]): number[] => [
  quad[0]!,
  quad[1]!,
  quad[4]! - quad[0]!,
  quad[5]! - quad[1]!,
];

test('the entry and its half in the Worker are loaded when they are needed', async ({ inspected }) => {
  const entryFiles = () =>
    inspected.page.evaluate(() =>
      performance.getEntriesByType('resource')
        .filter(({ name }) => name.includes('/cdp/')).length
    );
  expect(await entryFiles()).toBe(0);
  expect(await inspected.inspectorFiles()).toBe(0);
  await inspected.openSession();
  expect(await entryFiles()).toBeGreaterThan(0);
  // A session that has asked nothing.
  await inspected.send('DOM.enable');
  expect(await inspected.inspectorFiles()).toBe(0);
  await inspected.send('DOM.getDocument');
  expect(await inspected.inspectorFiles()).toBe(1);
});

test('the document is the tree of the card', async ({ inspected }) => {
  await inspected.openSession();
  const plain = await inspected.document(false);
  const page = plain.children?.[0];
  expect([
    plain.nodeName,
    plain.nodeType,
    plain.childNodeCount,
    page?.localName,
  ]).toEqual(['#document', 9, 1, 'page']);
  expect(page?.children?.map((node) => attributeOf(node, 'id')))
    .toEqual(['list']);
  // The tags of the card, what is not displayed included.
  expect(
    page?.children?.[0]?.children?.map((
      node,
    ) => [node.localName, attributeOf(node, 'id')]),
  ).toEqual([
    ['view', 'box'],
    ['text', 'text'],
    ['input', 'field'],
    ['view', 'hidden'],
    ['view', 'turned'],
    ['view', 'busy'],
  ]);
  const raw = findNode(plain, ({ localName }) => localName === 'raw-text');
  expect(raw && attributeOf(raw, 'text')).toBe('Hello inspector');

  const isField = ({ localName }: Cdp.CDPNode) => localName === 'input';
  expect(findNode(plain, isField)).toBeDefined();
  expect(findNode(plain, isField)?.shadowRoots).toBeUndefined();
  const shadow = findNode(await inspected.document(), isField)?.shadowRoots
    ?.[0];
  expect(shadow?.nodeType).toBe(11);
  expect(findNode(shadow!, ({ nodeType }) => nodeType === 3)).toBeDefined();
});

test('the nodes are found where they are drawn', async ({ inspected }) => {
  await inspected.openSession();
  for (const id of ['box', 'text', 'field', 'turned']) {
    const drawn = await inspected.drawnAt(id);
    const [left, top, , height] = drawn;
    const nodeId = await inspected.idOf(id);
    // Near the left edge, where a text has its glyphs.
    const hit = await inspected.send<{ nodeId: number }>(
      'DOM.getNodeForLocation',
      { x: left + 4, y: top + height / 2 },
    );
    expect(hit.nodeId, `the node drawn at #${id}`).toBe(nodeId);
    const { border } = await inspected.boxOf(nodeId);
    expectSame(rectangle(border), drawn, `the border box of #${id}`);
  }

  const [x, y] = await inspected.drawnAt('field');
  const inside = await inspected.send<{ nodeId: number }>(
    'DOM.getNodeForLocation',
    { x: x + 4, y: y + 10, includeUserAgentShadowDOM: true },
  );
  const shadow = findNode(
    await inspected.document(),
    ({ localName }) => localName === 'input',
  )!.shadowRoots![0]!;
  expect(findNode(shadow, ({ nodeId }) => nodeId === inside.nodeId))
    .toBeDefined();

  expect(await inspected.refused('DOM.getNodeForLocation', { x: -5, y: -5 }))
    .toBe('CDPProtocolError -32000 Could not find node at given location');
  expect(
    await inspected.refused('DOM.getBoxModel', {
      nodeId: await inspected.idOf('hidden'),
    }),
  ).toBe('CDPProtocolError -32000 Could not compute box model.');
});

test('the boxes of a node are the edges of the card apart', async ({ inspected }) => {
  await inspected.openSession();
  const { border, padding, content, margin, width, height } = await inspected
    .boxOf(await inspected.idOf('box'));
  const outer = rectangle(border);
  const grown = (...by: number[]) => outer.map((value, i) => value + by[i]!);
  // A border of 2 px, a padding of 3 px, and a margin of 4 px above and 6 px to the left.
  expectSame(rectangle(padding), grown(2, 2, -4, -4), 'the padding box');
  expectSame(rectangle(content), grown(5, 5, -10, -10), 'the content box');
  expectSame(rectangle(margin), grown(-6, -4, 6, 4), 'the margin box');
  expect([width, height]).toEqual(outer.slice(2).map(Math.round));
});

interface MatchedStyles {
  inlineStyle: Cdp.CSSStyle;
  matchedCSSRules: Cdp.RuleMatch[];
}

test('the styles of a node are those of the card', async ({ inspected }) => {
  await inspected.openSession();
  const nodeId = await inspected.idOf('box');
  const { computedStyle } = await inspected.send<
    { computedStyle: Cdp.CSSComputedStyleProperty[] }
  >('CSS.getComputedStyleForNode', { nodeId });
  const computed = Object.fromEntries(
    computedStyle.map(({ name, value }) => [name, value]),
  );
  expect([computed['color'], computed['opacity'], computed['display']])
    .toEqual(['rgb(1, 2, 3)', '0.5', 'linear']);

  const { inlineStyle, matchedCSSRules } = await inspected.send<MatchedStyles>(
    'CSS.getMatchedStylesForNode',
    { nodeId },
  );
  expect(inlineStyle.styleSheetId).toBe(`inline:${nodeId}`);
  expect(inlineStyle.cssProperties.map(({ text }) => text))
    .toEqual(['opacity: 0.5;']);
  // From the engine's own rule to the strongest, which has `rpx` as it is written.
  expect(matchedCSSRules[0]?.rule.origin).toBe('user-agent');
  const { rule, matchingSelectors } = matchedCSSRules.at(-1)!;
  expect(rule.origin).toBe('regular');
  expect(rule.selectorList.text).toContain('.box');
  expect(matchingSelectors).toEqual([0]);
  expect(rule.style.cssText).toContain('width: 150rpx;');
});

/** A range of one line of a style's text. */
const range = (line: number, startColumn: number, endColumn: number) => ({
  startLine: line,
  startColumn,
  endLine: line,
  endColumn,
});

// In a view 300 px wide, 1rpx is 0.4 px: the box of 150rpx is 60 px wide.
test('an edit is drawn when it is answered', async ({ inspected }) => {
  await inspected.openSession();
  const nodeId = await inspected.idOf('box');
  const edit = (styleSheetId: string, at: object, text: string) =>
    inspected.send<{ styles: Cdp.CSSStyle[] }>('CSS.setStyleTexts', {
      edits: [{ styleSheetId, range: at, text }],
    });
  const matched = () =>
    inspected.send<MatchedStyles>('CSS.getMatchedStylesForNode', { nodeId });
  expect(await inspected.sizeOf('box')).toEqual([60, 40]);

  const cssText = (await matched()).inlineStyle.cssText ?? '';
  const inline = await edit(
    `inline:${nodeId}`,
    range(0, cssText.length, cssText.length),
    `${cssText.trimEnd().endsWith(';') ? '' : ';'} height: 125rpx`,
  );
  expect(await inspected.sizeOf('box')).toEqual([60, 50]);
  expect(
    inline.styles[0]?.cssProperties.map(({ name, value }) => [name, value]),
  ).toEqual([['opacity', '0.5'], ['height', '125rpx']]);

  const { styleSheetId } = await inspected.send<{ styleSheetId: string }>(
    'CSS.createStyleSheet',
  );
  await inspected.send('CSS.setStyleSheetText', {
    styleSheetId,
    text: '.other {}\n.box { width: 90px }',
  });
  expect(await inspected.sizeOf('box')).toEqual([90, 50]);
  const { rule } = (await matched()).matchedCSSRules.at(-1)!;
  expect([rule.origin, rule.styleSheetId, rule.style.styleSheetId])
    .toEqual(['inspector', styleSheetId, styleSheetId]);
  const { styles } = await edit(styleSheetId, range(1, 7, 18), 'width: 200rpx');
  expect(styles[0]).toEqual({
    styleSheetId,
    cssProperties: [{
      name: 'width',
      value: '200rpx',
      important: false,
      text: 'width: 200rpx;',
    }],
    shorthandEntries: [],
    cssText: 'width: 200rpx;',
  });
  expect(await inspected.sizeOf('box')).toEqual([80, 50]);

  // The sheet is out of the layout after the session.
  await inspected.page.evaluate(() => cdp.dispose());
  await expect.poll(() => inspected.sizeOf('box')).toEqual([60, 50]);
});

test('an inline style edited to a blank text is no attribute', async ({ inspected }) => {
  await inspected.openSession();
  const nodeId = await inspected.idOf('turned');
  const styleOf = async () =>
    attributeOf(
      findNode(await inspected.document(), (node) => node.nodeId === nodeId)!,
      'style',
    );
  const { length } = (await styleOf())!;
  expect(length).toBeGreaterThan(0);
  const { styles } = await inspected.send<{ styles: Cdp.CSSStyle[] }>(
    'CSS.setStyleTexts',
    {
      edits: [{
        styleSheetId: `inline:${nodeId}`,
        range: range(0, 0, length),
        text: '  ',
      }],
    },
  );
  expect(styles[0]?.cssText).toBe('');
  expect(await styleOf()).toBeUndefined();
});

/** The value a style's text leaves each property with. */
const declarationsOf = (cssText: string): Record<string, string> =>
  Object.fromEntries(
    cssText.split(';').filter((text) => text.trim() !== '').map((text) => {
      const colon = text.indexOf(':');
      return [text.slice(0, colon).trim(), text.slice(colon + 1).trim()];
    }),
  );

// The card writes the same style all the time, but perhaps not between two turns
// of the test: a turn can find the text the one before it has added.
test('an edit is answered with the style it left', async ({ inspected }) => {
  const { engine, page, view } = inspected;
  await inspected.openSession();
  const styleSheetId = `inline:${await inspected.idOf('busy')}`;
  await engine.run(
    `(() => {
      const busy = ${inCard('busy')}
      let width = 0
      globalThis.turning = setInterval(() => {
        width = width % 50 + 1
        __SetInlineStyles(busy, 'width: ' + width + 'px; height: ' + width + 'px')
        __FlushElementTree()
      }, 1)
    })()`,
    view,
  );
  await expect.poll(async () => (await inspected.sizeOf('busy'))[0])
    .toBeGreaterThan(0);
  // As many turns as it takes to meet more than five widths of the card.
  const answers = await page.evaluate(async ([styleSheetId, range]) => {
    const edits = ['opacity: 0.25;', 'left: 1px;'].map((text) => ({
      styleSheetId,
      range,
      text,
    }));
    const answers: Cdp.CSSStyle[][] = [];
    const widths = new Set<string | undefined>();
    while (answers.length < 40 || widths.size <= 5) {
      const { styles } = await cdp.send('CSS.setStyleTexts', { edits });
      answers.push(styles);
      widths.add(
        styles[0]?.cssProperties.findLast(({ name }) => name === 'width')
          ?.value,
      );
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    return answers;
  }, [styleSheetId, range(0, 0, 0)] as const);
  await engine.run('clearInterval(globalThis.turning)', view);

  const torn = answers.filter((styles) => {
    const [first = '', second = ''] = styles.map(({ cssText }) => cssText);
    return styles.length !== 2
      || !first.startsWith('opacity: 0.25;')
      || second !== `left: 1px;${first}`
      || styles.some(({ cssText = '', cssProperties }) => {
        const said = Object.fromEntries(
          cssProperties.map(({ name, value }) => [name, value]),
        );
        const written = declarationsOf(cssText);
        return !/;width: (\d+)px; height: \1px;?$/.test(cssText)
          || Object.keys(said).length !== Object.keys(written).length
          || Object.entries(written).some(([name, value]) =>
            said[name] !== value
          );
      });
  });
  expect(torn).toEqual([]);
});

/** The corners of the two boxes of the highlight: the content box and the border box. */
const highlightedBoxes = (overlay: Locator): Promise<number[][]> =>
  overlay.locator('polygon').evaluateAll((polygons) =>
    polygons.map((polygon) =>
      polygon.getAttribute('points')!.split(' ').map(Number)
    )
  );

test('a highlight has the boxes of the node and stays on it', async ({ inspected }) => {
  const { overlay, page, view } = inspected;
  await inspected.openSession();
  const nodeId = await inspected.idOf('box');
  const highlight = (highlightConfig: object) =>
    inspected.send('Overlay.highlightNode', { nodeId, highlightConfig });
  await highlight({
    showInfo: true,
    marginColor: { r: 9, g: 8, b: 7, a: 0.5 },
  });
  const { content, border, width, height } = await inspected.boxOf(nodeId);
  expect(await highlightedBoxes(overlay)).toEqual([content, border]);
  // The label has the Lynx tag.
  await expect(overlay.locator('text')).toHaveText(
    `view ${width} × ${height}`,
  );
  expect(
    await overlay.locator('path').evaluateAll((paths) =>
      paths.map((path) => path.getAttribute('fill'))
    ),
  ).toEqual(['none', 'rgba(9, 8, 7, 0.5)']);
  const origin = await overlay.evaluate((svg) => {
    const { left, top } = svg.getBoundingClientRect();
    const outer = document.getElementById('view')!.getBoundingClientRect();
    return { left: left - outer.left, top: top - outer.top };
  });
  expect(origin).toEqual(EDGE);

  /** How far the drawn border box is from the drawn element. */
  const apart = () =>
    page.evaluate((selector) => {
      const outline = document.querySelectorAll(`${selector} polygon`)[1]!
        .getBoundingClientRect();
      const box = document.getElementById('view')!.shadowRoot!
        .getElementById('box')!.getBoundingClientRect();
      return Math.max(
        ...(['left', 'top', 'width', 'height'] as const).map((side) =>
          Math.abs(outline[side] - box[side])
        ),
      );
    }, OVERLAY);
  expect(await apart()).toBeLessThan(0.01);
  await view.evaluate((view) => {
    view.style.marginLeft = '15px';
  });
  await expect.poll(apart).toBeLessThan(0.01);

  await inspected.send('Overlay.hideHighlight');
  await expect(overlay).toHaveCount(0);
  await highlight({});
  await highlight({});
  await expect(overlay).toHaveCount(1);
  await inspected.send('Overlay.disable');
  await expect(overlay).toHaveCount(0);
});

test('a highlight changes with the card and ends with the box', async ({ inspected }) => {
  const { engine, overlay, page } = inspected;
  await inspected.openSession();
  await engine.worker.evaluate(() => {
    globalThis.questions = 0;
    globalThis.addEventListener('message', ({ data }) => {
      if (data.message?.type === 'request') questions += 1;
    });
  });
  const questionsAsked = () => engine.worker.evaluate(() => questions);
  await inspected.send('Overlay.highlightNode', {
    nodeId: await inspected.idOf('box'),
    highlightConfig: {},
  });
  /** The border and the padding on the left. */
  const inset = async () => {
    const [content, border] = await highlightedBoxes(overlay);
    return content![0]! - border![0]!;
  };
  expect(await inset()).toBe(5);
  await inspected.padBox('11px');
  await expect.poll(inset).toBe(13);

  // A frame without a flush asks the engine nothing.
  const before = await questionsAsked();
  expect(before).toBeGreaterThan(0);
  await page.evaluate(async () => {
    for (let frame = 0; frame < 5; frame += 1) {
      await new Promise(requestAnimationFrame);
    }
  });
  expect(await questionsAsked()).toBe(before);

  await inspected.padBox('3px; display: none');
  await expect(overlay).toHaveCount(0);
});

test('a screenshot the person refuses is an error', async ({ inspected }) => {
  await inspected.openSession();
  await inspected.page.evaluate(() => {
    navigator.mediaDevices.getDisplayMedia = () =>
      Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));
  });
  expect(await inspected.refused('Page.captureScreenshot')).toBe(
    'CDPProtocolError -32000 Screen capture failed: Permission denied',
  );
});

test('a screenshot is a picture of the view without the highlight', async ({ inspected }) => {
  const { overlay, page } = inspected;
  await inspected.openSession();
  await inspected.send('Overlay.highlightNode', {
    nodeId: await inspected.idOf('box'),
    highlightConfig: {},
  });
  const clip = { x: 50, y: 60, width: 40, height: 20 };
  // The stream is the view's border box, red, and blue where the clip is.
  const size = await page.evaluate(({ clip, edge, selector }) => {
    const { width, height } = document.getElementById('view')!
      .getBoundingClientRect();
    const canvas = Object.assign(document.createElement('canvas'), {
      width,
      height,
    });
    const context = canvas.getContext('2d')!;
    globalThis.captured = { asked: 0, crops: [], visibility: [], tracks: [] };
    const paint = () => {
      context.fillStyle = 'rgb(255, 0, 0)';
      context.fillRect(0, 0, width, height);
      context.fillStyle = 'rgb(0, 0, 255)';
      context.fillRect(
        edge.left + clip.x,
        edge.top + clip.y,
        clip.width,
        clip.height,
      );
      const overlay = document.querySelector<SVGElement>(selector);
      if (overlay !== null) captured.visibility.push(overlay.style.visibility);
      requestAnimationFrame(paint);
    };
    paint();
    navigator.mediaDevices.getDisplayMedia = () => {
      captured.asked += 1;
      const stream = canvas.captureStream();
      const [track] = stream.getVideoTracks();
      captured.tracks.push(track!);
      Object.assign(track!, {
        cropTo: (target: unknown) => {
          captured.crops.push(target);
          return Promise.resolve();
        },
      });
      return Promise.resolve(stream);
    };
    return [width, height];
  }, { clip, edge: EDGE, selector: OVERLAY });

  /** The size of a picture, the colors near two of its corners and how its data begins. */
  const picture = (params: object) =>
    page.evaluate(async (params) => {
      const { data } = await cdp.send(
        'Page.captureScreenshot',
        params as never,
      ) as { data: string };
      const bytes = Uint8Array.from(atob(data), (byte) => byte.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes]));
      const { width, height } = bitmap;
      const context = new OffscreenCanvas(width, height).getContext('2d')!;
      context.drawImage(bitmap, 0, 0);
      const colorAt = (x: number, y: number) =>
        context.getImageData(x, y, 1, 1).data[2]! > 200 ? 'blue' : 'red';
      return [
        width,
        height,
        colorAt(2, 2),
        colorAt(width - 3, height - 3),
        data.slice(0, 4),
      ];
    }, params);
  // The base64 of a PNG begins with `iVBO`, that of a JPEG with `/9j/`.
  expect(await picture({})).toEqual([...size, 'red', 'red', 'iVBO']);
  expect(
    await picture({
      format: 'jpeg',
      quality: 90,
      clip: { ...clip, scale: 2 },
    }),
  ).toEqual([80, 40, 'blue', 'blue', '/9j/']);
  // The tab is captured once and cropped to an element.
  expect(
    await page.evaluate(() => [
      captured.asked,
      captured.crops.map((target) => Object.prototype.toString.call(target)),
      captured.visibility.includes('hidden'),
    ]),
  ).toEqual([1, ['[object CropTarget]'], true]);
  await expect(overlay).toBeVisible();

  await inspected.send('Page.disable');
  expect(await page.evaluate(() => captured.tracks[0]!.readyState))
    .toBe('ended');
  // One under way fails when the domain is disabled.
  expect(
    await page.evaluate(async () => {
      const waiting = cdp.send('Page.captureScreenshot').then(
        () => 'answered',
        ({ name, code, message }) => `${name} ${code} ${message}`,
      );
      await cdp.send('Page.disable');
      return waiting;
    }),
  ).toBe('CDPProtocolError -32000 Page domain disabled');
});

test('a session goes on from one card to the next', async ({ inspected }) => {
  const { overlay, page, view } = inspected;
  await inspected.openSession();
  await inspected.send('DOM.enable');
  const old = await inspected.idOf('box');
  await inspected.send('Overlay.highlightNode', {
    nodeId: old,
    highlightConfig: {},
  });
  await inspected.send('CSS.createStyleSheet');

  // The bundle of the second card comes when the test says so.
  const { promise: released, resolve: release } = Promise.withResolvers<void>();
  await page.route(`**${CARD}`, async (route) => {
    await released;
    await route.continue();
  });
  const requested = page.waitForRequest(`**${CARD}`);
  await view.evaluate((view) => {
    (view as LynxViewElement).reload();
  });
  await requested;
  await expect(overlay).toHaveCount(0);
  await expect.poll(() => inspected.refused('CSS.createStyleSheet'))
    .toBe('CDPProtocolError -32000 No card is shown');
  expect((await inspected.document()).childNodeCount).toBe(0);
  const told = () => page.evaluate(() => [viewTold.loads, documentUpdates]);
  expect(await told()).toEqual([1, 0]);
  release();
  await expect.poll(told).toEqual([2, 1]);
  await expect(view.locator('#box')).toBeVisible();
  // The ids of the new card are new.
  expect(await inspected.idOf('box')).toBeGreaterThan(old);

  const element = await view.elementHandle();
  await element!.evaluate((view) => {
    view.remove();
  });
  await expect.poll(() =>
    page.evaluate(() =>
      cdp.send('DOM.getDocument').then(
        ({ root }) => root.childNodeCount,
      )
    )
  ).toBe(0);
  // The view is as it was before the session.
  expect(
    await element!.evaluate((view) => {
      const during = 'inspector' in view;
      cdp.dispose();
      return [during, 'inspector' in view];
    }),
  ).toEqual([true, false]);
});
