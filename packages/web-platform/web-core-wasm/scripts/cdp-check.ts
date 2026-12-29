// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Checks the `./cdp` entry on a card in headless Chrome: every method, the one
// event, and what an edit and a highlight do on the page. The unit tests
// (`tests/cdp/`) have the errors and the shapes of the answers; this one has
// what needs the engine and a layout: the answers agree with what is drawn.
//
// The engine's Worker is tapped (`engine-tap.ts`): it says whether the Worker has
// loaded its half of the inspector, and has a card change itself while it is
// edited.
//
// The view has a border and a padding and does not stand at the page's origin,
// so a coordinate from the wrong corner fails.
//
// Capturing the tab takes a person's permission, for which headless Chrome waits
// without an end. So `getDisplayMedia` is replaced: first by a refusal, then by
// the stream of a canvas, with a `cropTo` that only records its target. The
// capture of a tab and its crop by the browser are not exercised.
//
// Run after `pnpm turbo build --filter @lynx-js/web-core-wasm`:
//   node scripts/cdp-check.ts [--chrome <path>]

import { encodeLynxXML } from '@lynx-js/web-core/encode';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import type {
  BoxModel,
  CDPNode,
  CSSStyle,
  RuleMatch,
} from '../ts/cdp/types.ts';
import {
  check,
  dist,
  evaluate,
  lynxViewTag,
  runCheckPage,
  same,
  waitFor,
} from './chrome-check.ts';
import {
  ENGINE_TAP,
  inEngine,
  inWorker,
  tapEngineWorkers,
} from './engine-tap.ts';

const card = encodeLynxXML(
  `<lynx engine-version="4.2"><style>
.box { width: 150rpx; height: 40px; margin: 4px 0 0 6px; border: 2px solid red; padding: 3px; color: rgb(1, 2, 3) }
</style><script thread="main">
globalThis.renderPage = () => {
  const page = __CreatePage('0', 0)
  __SetInlineStyles(page, 'display: flex; flex-direction: column; align-items: flex-start')
  const add = (element, id) => { __SetID(element, id); __AppendElement(page, element); return element }
  const box = add(__CreateView(0), 'box')
  __SetClasses(box, 'box')
  __SetInlineStyles(box, 'opacity: 0.5')
  __AppendElement(add(__CreateText(0), 'text'), __CreateRawText('Hello inspector'))
  __SetInlineStyles(add(__CreateElement('x-input', 0), 'field'), 'width: 80px; height: 20px')
  __SetInlineStyles(add(__CreateView(0), 'hidden'), 'display: none')
  __SetInlineStyles(add(__CreateView(0), 'turned'), 'width: 40px; height: 20px; border: 1px solid; transform: rotate(90deg)')
  const busy = add(__CreateView(0), 'busy')
  let width = 0, turning
  const turn = () => { width = width % 50 + 1; __SetInlineStyles(busy, 'width: ' + width + 'px; height: ' + width + 'px') ; __FlushElementTree() }
  globalThis.startTurning = () => { turning = setInterval(turn, 1) }
  globalThis.stopTurning = () => { clearInterval(turning) }
  globalThis.padBox = (padding) => { __SetInlineStyles(box, 'opacity: 0.5; padding: ' + padding); __FlushElementTree() }
  __FlushElementTree()
}
</script></lynx>`,
);
if (!card.success) throw new Error(card.message);
const { buffer } = card;

const html =
  `<!doctype html><meta charset="utf-8"><style>body { margin: 20px 0 0 30px }</style><body><script type="module">
window.errors = []
document.addEventListener('error', (event) => { if (event.detail !== undefined) errors.push(String(event.detail.error?.message)) }, true)
${ENGINE_TAP}
await import('/dist/client/index.js')
window.view = document.createElement('${lynxViewTag}')
view.style.cssText = 'display: flex; width: 300px; height: 300px; border: 3px solid blue; padding: 5px 7px'
view.id = 'view'
view.url = '/card.web.bundle'
window.loads = 0
view.addEventListener('load', () => { loads += 1 })
document.body.append(view)
window.openSession = async () => {
  const { getCDPSession } = await import('/dist/cdp/index.js')
  window.cdp = getCDPSession(view)
  window.updates = 0
  cdp.on('DOM.documentUpdated', () => { updates += 1 })
}
window.send = (method, params) => cdp.send(method, params)
window.refused = (method, params) => cdp.send(method, params).then(() => 'answered', ({ name, code, message }) => [name, code, message].join(' '))
window.drawn = (id) => view.shadowRoot.getElementById(id).getBoundingClientRect()
/** The rectangle of an element from the content box of the view. */
window.drawnAt = (id) => {
  const outer = view.getBoundingClientRect()
  const { left, top, width, height } = drawn(id)
  return [left - outer.left - 10, top - outer.top - 8, width, height]
}
window.ready = true
</script>`;

const send = <T>(
  method: string,
  params: Record<string, unknown> = {},
): Promise<T> =>
  evaluate<T>(`send(${JSON.stringify(method)}, ${JSON.stringify(params)})`);

const refused = (
  method: string,
  params: Record<string, unknown> = {},
): Promise<string> =>
  evaluate(`refused(${JSON.stringify(method)}, ${JSON.stringify(params)})`);

function findNode(
  node: CDPNode,
  matches: (node: CDPNode) => boolean,
): CDPNode | undefined {
  if (matches(node)) return node;
  for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) {
    const found = findNode(child, matches);
    if (found !== undefined) return found;
  }
  return undefined;
}

function attributeOf({ attributes = [] }: CDPNode, name: string) {
  const at = attributes.findIndex((entry, index) =>
    index % 2 === 0 && entry === name
  );
  return at === -1 ? undefined : attributes[at + 1];
}

async function documentRoot(pierce = true): Promise<CDPNode> {
  const { root } = await send<{ root: CDPNode }>('DOM.getDocument', {
    depth: -1,
    pierce,
  });
  return root;
}

async function idOf(id: string): Promise<number> {
  const node = findNode(
    await documentRoot(),
    (each) => attributeOf(each, 'id') === id,
  );
  if (node === undefined) throw new Error(`the tree has no #${id}`);
  return node.nodeId;
}

const near = (a: number[], b: number[]): boolean =>
  a.length === b.length
  && a.every((value, at) => Math.abs(value - b[at]!) < 0.01);

const rectangle = (quad: number[]): number[] => [
  quad[0]!,
  quad[1]!,
  quad[4]! - quad[0]!,
  quad[5]! - quad[1]!,
];

async function boxOf(nodeId: number): Promise<BoxModel> {
  return (await send<{ model: BoxModel }>('DOM.getBoxModel', { nodeId })).model;
}

/** No file the client loads names the entry or holds a part of it; the half in the engine's Worker is in a file of its own. */
function checkIsolation(): void {
  const programs = readdirSync(dist, { recursive: true, encoding: 'utf8' })
    .filter((file) =>
      file.endsWith('.js') && !file.startsWith(`cdp${path.sep}`)
    );
  check(programs.length > 20, `the built files: ${String(programs.length)}`);
  const holds = (text: string): boolean =>
    /\b(?:from|import)\s*\(?\s*['"][^'"]*\/cdp\//.test(text)
    || text.includes('data-lynx-cdp-overlay')
    || text.includes('getNodeForLocation');
  same(
    programs.filter((file) =>
      holds(readFileSync(path.join(dist, file), 'utf8'))
    ),
    [],
    'no other built file has the entry',
  );
  check(
    holds(readFileSync(path.join(dist, 'cdp/index.js'), 'utf8')),
    'the entry has what the others are searched for',
  );
  same(
    programs.filter((file) =>
      readFileSync(path.join(dist, file), 'utf8').includes(
        'SourceRange out of bounds',
      )
    ),
    [path.join('engine-worker', 'inspector.js')],
    'one file has the half in the engine\'s Worker',
  );
}

async function checkDom(): Promise<void> {
  same(await send('DOM.enable'), {}, 'DOM.enable');
  const plain = await documentRoot(false);
  const page = plain.children?.[0];
  same(
    [plain.nodeName, plain.nodeType, plain.childNodeCount, page?.localName],
    ['#document', 9, 1, 'page'],
    'the root is a document with the page',
  );
  same(
    page?.children?.map((node) => [node.localName, attributeOf(node, 'id')]),
    [
      ['view', 'box'],
      ['text', 'text'],
      ['input', 'field'],
      ['view', 'hidden'],
      ['view', 'turned'],
      ['view', 'busy'],
    ],
    'the tree has the tags of the card, what is not displayed included',
  );
  const raw = findNode(plain, ({ localName }) => localName === 'raw-text');
  same(
    raw && attributeOf(raw, 'text'),
    'Hello inspector',
    'a raw-text has its text as an attribute',
  );
  const field = findNode(plain, ({ localName }) => localName === 'input');
  check(field?.shadowRoots === undefined, 'no shadow tree without pierce');
  const pierced = await documentRoot();
  const shadow = findNode(pierced, ({ localName }) => localName === 'input')
    ?.shadowRoots?.[0];
  check(
    shadow?.nodeType === 11
      && findNode(shadow, ({ nodeType }) => nodeType === 3) !== undefined,
    'the shadow tree of a field has a text node',
  );

  for (const id of ['box', 'text', 'field', 'turned']) {
    const [left, top, width, height] = await evaluate<number[]>(
      `drawnAt(${JSON.stringify(id)})`,
    ) as [number, number, number, number];
    // Near the left edge, where a text has its glyphs.
    const at = { x: left + 4, y: top + height / 2 };
    const nodeId = await idOf(id);
    const hit = await send<{ nodeId: number; frameId: string }>(
      'DOM.getNodeForLocation',
      at,
    );
    same(hit.nodeId, nodeId, `the node drawn at #${id}`);
    const model = await boxOf(nodeId);
    check(
      near(rectangle(model.border), [left, top, width, height]),
      `the border box of #${id} is the drawn rectangle: ${
        JSON.stringify([model.border, left, top, width, height])
      }`,
    );
  }
  const [x, y] = await evaluate<[number, number]>(`drawnAt('field')`);
  const inside = await send<{ nodeId: number }>('DOM.getNodeForLocation', {
    x: x + 4,
    y: y + 10,
    includeUserAgentShadowDOM: true,
  });
  check(
    shadow !== undefined
      && findNode(
          await documentRoot(),
          ({ shadowRoots }) =>
            shadowRoots !== undefined
            && findNode(
                shadowRoots[0]!,
                ({ nodeId }) => nodeId === inside.nodeId,
              )
              !== undefined,
        ) !== undefined,
    'with the flag, the node inside the shadow tree of the field',
  );
  same(
    await refused('DOM.getNodeForLocation', { x: -5, y: -5 }),
    'CDPProtocolError -32000 Could not find node at given location',
    'a location outside the view',
  );
  same(
    await refused('DOM.getBoxModel', { nodeId: await idOf('hidden') }),
    'CDPProtocolError -32000 Could not compute box model.',
    'the box of what is not displayed',
  );

  const { border, padding, content, margin, width, height } = await boxOf(
    await idOf('box'),
  );
  const outer = rectangle(border);
  const grown = (by: [number, number, number, number]): number[] => [
    outer[0]! + by[0],
    outer[1]! + by[1],
    outer[2]! + by[2],
    outer[3]! + by[3],
  ];
  check(
    near(rectangle(padding), grown([2, 2, -4, -4]))
      && near(rectangle(content), grown([5, 5, -10, -10]))
      && near(rectangle(margin), grown([-6, -4, 6, 4])),
    `the other boxes are the card's edges away: ${
      JSON.stringify({ border, padding, content, margin })
    }`,
  );
  same([width, height], outer.slice(2).map(Math.round), 'the size');
}

async function checkCss(): Promise<void> {
  same([await send('CSS.enable'), await send('CSS.disable')], [{}, {}], 'CSS');
  const nodeId = await idOf('box');
  const computed = async (name: string): Promise<string | undefined> =>
    (await send<{ computedStyle: { name: string; value: string }[] }>(
      'CSS.getComputedStyleForNode',
      { nodeId },
    )).computedStyle.find((property) => property.name === name)?.value;
  same(
    [
      await computed('color'),
      await computed('opacity'),
      await computed('display'),
    ],
    ['rgb(1, 2, 3)', '0.5', 'linear'],
    'computed values are the card\'s',
  );

  interface Matched {
    inlineStyle: CSSStyle;
    matchedCSSRules: RuleMatch[];
  }
  const matched = (): Promise<Matched> =>
    send('CSS.getMatchedStylesForNode', { nodeId });
  const first = await matched();
  const inline = `inline:${String(nodeId)}`;
  same(first.inlineStyle.styleSheetId, inline, 'the inline style has an id');
  same(
    first.inlineStyle.cssProperties.map(({ text }) => text),
    ['opacity: 0.5;'],
    'the inline declarations',
  );
  const { rule, matchingSelectors } = first.matchedCSSRules.at(-1)!;
  same(
    [
      rule.origin,
      rule.selectorList.text.includes('.box'),
      matchingSelectors,
      rule.style.cssText?.includes('width: 150rpx;'),
    ],
    ['regular', true, [0], true],
    `the class rule is the strongest, with rpx as written: ${
      JSON.stringify(rule)
    }`,
  );
  same(
    first.matchedCSSRules[0]?.rule.origin,
    'user-agent',
    'the engine\'s own rule comes first',
  );

  const size = (): Promise<number[]> =>
    evaluate(`[drawn('box').width, drawn('box').height]`);
  // Of a view 300px wide 150rpx are 60px, with or without the border and the padding.
  const before = await size();
  const cssText = first.inlineStyle.cssText ?? '';
  const edited = await send<{ styles: CSSStyle[] }>('CSS.setStyleTexts', {
    edits: [{
      styleSheetId: inline,
      range: {
        startLine: 0,
        startColumn: cssText.length,
        endLine: 0,
        endColumn: cssText.length,
      },
      text: `${cssText.trimEnd().endsWith(';') ? '' : ';'} height: 125rpx`,
    }],
  });
  same(
    await size(),
    [before[0], before[1]! + 10],
    'the inline height is drawn when the edit is answered',
  );
  same(
    edited.styles[0]?.cssProperties.map(({ name, value }) => [name, value]),
    [['opacity', '0.5'], ['height', '125rpx']],
    'the answer is the inline style after the edit',
  );
  same(
    await refused('CSS.setStyleTexts', {
      edits: [{
        styleSheetId: inline,
        range: { startLine: 1, startColumn: 0, endLine: 1, endColumn: 0 },
        text: '',
      }],
    }),
    'CDPProtocolError -32602 SourceRange out of bounds',
    'a range outside the text',
  );

  const { styleSheetId } = await send<{ styleSheetId: string }>(
    'CSS.createStyleSheet',
  );
  same(
    await send('CSS.setStyleSheetText', {
      styleSheetId,
      text: '.other {}\n.box { width: 90px }',
    }),
    {},
    'CSS.setStyleSheetText',
  );
  const box = (width: number) => [width + before[0]! - 60, before[1]! + 10];
  same(await size(), box(90), 'an inspector sheet is laid out');
  const last = (await matched()).matchedCSSRules.at(-1)!.rule;
  same(
    [last.origin, last.styleSheetId, last.style.styleSheetId],
    ['inspector', styleSheetId, styleSheetId],
    'its rule is the inspector\'s',
  );
  const { styles } = await send<{ styles: CSSStyle[] }>('CSS.setStyleTexts', {
    edits: [{
      styleSheetId,
      range: { startLine: 1, startColumn: 7, endLine: 1, endColumn: 18 },
      text: 'width: 200rpx',
    }],
  });
  same(
    styles[0],
    {
      styleSheetId,
      cssProperties: [{
        name: 'width',
        value: '200rpx',
        important: false,
        text: 'width: 200rpx;',
      }],
      shorthandEntries: [],
      cssText: 'width: 200rpx;',
    },
    'the edited rule is answered with its declarations',
  );
  same(await size(), box(80), 'and laid out');

  const turned = await idOf('turned');
  const own = `inline:${String(turned)}`;
  const at = (endColumn: number) => ({
    startLine: 0,
    startColumn: 0,
    endLine: 0,
    endColumn,
  });
  const setStyle = async (endColumn: number, text: string) =>
    (await send<{ styles: CSSStyle[] }>('CSS.setStyleTexts', {
      edits: [{ styleSheetId: own, range: at(endColumn), text }],
    })).styles[0]?.cssText;
  const styleOf = async (): Promise<string | undefined> =>
    attributeOf(
      findNode(await documentRoot(), (node) => node.nodeId === turned)!,
      'style',
    );
  const kept = await styleOf() ?? '';
  same(
    [await setStyle(kept.length, '  '), await styleOf() ?? null],
    ['', null],
    'an inline style edited to a blank text is no attribute',
  );
  await setStyle(0, kept);
}

async function checkOverlay(): Promise<void> {
  const nodeId = await idOf('box');
  same(await send('Overlay.enable'), {}, 'Overlay.enable');
  const highlight = (config: object): Promise<unknown> =>
    send('Overlay.highlightNode', { nodeId, highlightConfig: config });
  const shown = `document.querySelectorAll('[data-lynx-cdp-overlay]')`;
  await highlight({
    showInfo: true,
    marginColor: { r: 9, g: 8, b: 7, a: 0.5 },
  });
  const read = () =>
    evaluate<{ boxes: number[][]; origin: number[]; label: string }>(`(() => {
      const [svg] = ${shown}
      const outer = view.getBoundingClientRect()
      return {
        boxes: Array.from(svg.querySelectorAll('polygon'), (polygon) => polygon.getAttribute('points').split(' ').map(Number)),
        origin: [svg.getBoundingClientRect().left - outer.left, svg.getBoundingClientRect().top - outer.top],
        label: svg.querySelector('text').textContent,
      }
    })()`);
  const model = await boxOf(nodeId);
  const drawn = await read();
  same(drawn.boxes, [model.content, model.border], 'the boxes of the model');
  same(drawn.origin, [10, 8], 'the highlight stands at the content box');
  same(
    drawn.label,
    `view ${String(model.width)} × ${String(model.height)}`,
    'the label has the Lynx tag and the size',
  );
  same(
    await evaluate(
      `Array.from(${shown}[0].querySelectorAll('path'), (path) => path.getAttribute('fill'))`,
    ),
    ['none', 'rgba(9, 8, 7, 0.5)'],
    'the margin is colored when a color is given',
  );
  const outline = await evaluate<number[]>(`(() => {
    const { left, top, width, height } = ${shown}[0].querySelectorAll('polygon')[1].getBoundingClientRect()
    const at = drawn('box')
    return [left - at.left, top - at.top, width - at.width, height - at.height]
  })()`);
  check(
    near(outline, [0, 0, 0, 0]),
    `the outline is on the drawn element: ${JSON.stringify(outline)}`,
  );
  await evaluate(`void (view.style.marginLeft = '15px')`);
  await waitFor(
    `Math.abs(${shown}[0].querySelectorAll('polygon')[1].getBoundingClientRect().left - drawn('box').left) < 0.01`,
    'the highlight to follow the view',
  );
  same(await send('Overlay.hideHighlight'), {}, 'Overlay.hideHighlight');
  same(await evaluate(`${shown}.length`), 0, 'the highlight is gone');
  await highlight({});
  await highlight({});
  same(await evaluate(`${shown}.length`), 1, 'one highlight at a time');
  await send('Overlay.disable');
  same(await evaluate(`${shown}.length`), 0, 'Overlay.disable hides it');
  await checkOverlayEdges(nodeId, shown);
}

/** The widths of a highlight's boxes follow the card, and it ends with the box. */
async function checkOverlayEdges(nodeId: number, shown: string): Promise<void> {
  await send('Overlay.highlightNode', { nodeId, highlightConfig: {} });
  const inset = `(() => {
    const [svg] = ${shown}
    const [content, border] = Array.from(svg.querySelectorAll('polygon'), (polygon) => Number(polygon.getAttribute('points').split(' ')[0]))
    return content - border
  })()`;
  same(await evaluate(inset), 5, 'the border and the padding of the card');
  await inEngine(`padBox('11px')`);
  await waitFor(`${inset} === 13`, 'the highlight to have the new padding');
  const asked =
    `engineOf('view').sent.filter(({ type }) => type === 'request').length`;
  same(
    await evaluate(`(async () => {
      const before = ${asked}
      for (let frame = 0; frame < 5; frame += 1) await new Promise(requestAnimationFrame)
      return ${asked} - before
    })()`),
    0,
    'a frame without a flush asks the engine nothing',
  );
  await inEngine(`padBox('3px; display: none')`);
  await waitFor(`${shown}.length === 0`, 'the highlight to end with the box');
  await inEngine(`padBox('3px')`);
  await waitFor(`drawn('box').width > 0`, 'the box to be drawn again');
}

/** An edit and what it is answered with are of one moment, though the card writes the same style all the time. */
async function checkMoment(): Promise<void> {
  const nodeId = await idOf('busy');
  const styleSheetId = `inline:${String(nodeId)}`;
  await inEngine(`startTurning()`);
  await waitFor(`drawn('busy').width > 0`, 'the card to change');
  const start = { startLine: 0, startColumn: 0, endLine: 0, endColumn: 0 };
  const answers = await evaluate<CSSStyle[][]>(`(async () => {
    const answers = []
    const edits = ['opacity: 0.25;', 'left: 1px;'].map((text) => ({ styleSheetId: '${styleSheetId}', range: ${
    JSON.stringify(start)
  }, text }))
    for (let turn = 0; turn < 40; turn += 1) {
      answers.push((await send('CSS.setStyleTexts', { edits })).styles)
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    return answers
  })()`);
  await inEngine(`stopTurning()`);
  const widths = new Set<string | undefined>();
  const torn = answers.filter(([first, second]) => {
    const written = /^opacity: 0\.25;(width: (\d+)px; height: \2px);?$/.exec(
      first?.cssText ?? '',
    );
    widths.add(written?.[2]);
    const text = (style: CSSStyle | undefined): string =>
      (style?.cssProperties ?? []).map(({ name, value }) => `${name}: ${value}`)
        .join('; ');
    return written === null
      || text(first) !== `opacity: 0.25; ${written[1]!}`
      || second?.cssText !== `left: 1px;${first!.cssText!}`
      || text(second) !== `left: 1px; ${text(first)}`;
  });
  same(torn, [], 'an edit is answered with the style it left');
  check(
    widths.size > 5,
    `the card changed between the edits: ${JSON.stringify([...widths])}`,
  );
}

/** The files of the inspector the engine's Worker has loaded. */
const inspectorFiles = (): Promise<number> =>
  inWorker(
    `performance.getEntriesByType('resource').filter(({ name }) => name.includes('inspector')).length`,
  );

async function checkScreenshot(): Promise<void> {
  same(await send('Page.enable'), {}, 'Page.enable');
  same(
    await evaluate(`(() => {
      navigator.mediaDevices.getDisplayMedia = () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError'))
      return refused('Page.captureScreenshot')
    })()`),
    'CDPProtocolError -32000 Screen capture failed: Permission denied',
    'a screenshot the person refuses',
  );
  const nodeId = await idOf('box');
  await send('Overlay.highlightNode', { nodeId, highlightConfig: {} });
  // The tab: the view's border box, blue where the clip is taken.
  await evaluate(`void (() => {
    const { width, height } = view.getBoundingClientRect()
    const canvas = Object.assign(document.createElement('canvas'), { width, height })
    window.captured = { width, height, asked: 0, crops: [], hidden: [], tracks: [] }
    const paint = () => {
      const context = canvas.getContext('2d')
      context.fillStyle = 'rgb(255, 0, 0)'
      context.fillRect(0, 0, width, height)
      context.fillStyle = 'rgb(0, 0, 255)'
      context.fillRect(10 + 50, 8 + 60, 40, 20)
      const overlay = document.querySelector('[data-lynx-cdp-overlay]')
      if (overlay) captured.hidden.push(overlay.style.visibility)
      requestAnimationFrame(paint)
    }
    paint()
    navigator.mediaDevices.getDisplayMedia = async () => {
      captured.asked += 1
      const stream = canvas.captureStream()
      const [track] = stream.getVideoTracks()
      track.cropTo = async (target) => { captured.crops.push(target) }
      captured.tracks.push(track)
      return stream
    }
  })()`);
  const picture = (params: object): Promise<unknown> =>
    evaluate(`(async () => {
      const { data } = await send('Page.captureScreenshot', ${
      JSON.stringify(params)
    })
      const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(data), (byte) => byte.charCodeAt(0))]))
      const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')
      context.drawImage(bitmap, 0, 0)
      const at = (x, y) => context.getImageData(x, y, 1, 1).data[2] > 200 ? 'blue' : 'red'
      return [bitmap.width, bitmap.height, at(2, 2), at(bitmap.width - 3, bitmap.height - 3), data.slice(0, 4)]
    })()`);
  const [width, height] = await evaluate<number[]>(
    `[captured.width, captured.height]`,
  );
  same(
    await picture({}),
    [width, height, 'red', 'red', 'iVBO'],
    'a PNG of the whole view',
  );
  same(
    await picture({
      format: 'jpeg',
      quality: 90,
      clip: { x: 50, y: 60, width: 40, height: 20, scale: 2 },
    }),
    [80, 40, 'blue', 'blue', '/9j/'],
    'a JPEG of a clip from the content box, scaled',
  );
  same(
    await evaluate(
      `[captured.asked, captured.crops.length, captured.crops[0] instanceof CropTarget]`,
    ),
    [1, 1, true],
    'the tab is captured once and cropped to the view',
  );
  same(
    await evaluate(
      `[captured.hidden.includes('hidden'), document.querySelector('[data-lynx-cdp-overlay]').style.visibility]`,
    ),
    [true, ''],
    'the highlight is hidden while a picture is taken',
  );
  await send('Page.disable');
  same(
    await evaluate(`captured.tracks[0].readyState`),
    'ended',
    'Page.disable ends the capture',
  );
  same(
    await evaluate(`(async () => {
      const waiting = refused('Page.captureScreenshot')
      await send('Page.disable')
      return waiting
    })()`),
    'CDPProtocolError -32000 Page domain disabled',
    'a screenshot under way fails when the domain is disabled',
  );
  await send('Overlay.hideHighlight');
}

async function checkEnd(): Promise<void> {
  const nodeId = await idOf('box');
  const size = `drawn('box').width`;
  const edited = await evaluate<number>(size);
  await evaluate(`cdp.dispose()`);
  await waitFor(
    `${size} === ${String(edited - 20)}`,
    'the inspector sheet to be out of the layout after dispose',
  );
  same(
    await refused('DOM.getBoxModel', { nodeId }),
    'CDPProtocolError -32000 Session disposed',
    'a disposed session',
  );

  await evaluate(`openSession()`);
  await send('DOM.enable');
  const old = await idOf('box');
  await send('Overlay.highlightNode', { nodeId: old, highlightConfig: {} });
  await send('CSS.createStyleSheet');
  const early = await evaluate(`(async () => {
    const before = loads
    view.reload()
    while (view.inspectedCard !== undefined || document.querySelector('[data-lynx-cdp-overlay]') !== null) await new Promise((resolve) => setTimeout(resolve))
    const answers = [loads === before, await refused('CSS.createStyleSheet'), (await send('DOM.getDocument', { depth: -1 })).root.childNodeCount, updates]
    while (loads === before) await new Promise((resolve) => setTimeout(resolve))
    return answers
  })()`);
  same(
    early,
    [true, 'CDPProtocolError -32000 No card is shown', 0, 0],
    'between two cards nothing is highlighted, an edit is refused and the document is empty',
  );
  same(await evaluate(`updates`), 1, 'one DOM.documentUpdated per load');
  same(
    await refused('DOM.getBoxModel', { nodeId: old }),
    'CDPProtocolError -32000 Could not find node with given id',
    'an id from before the reload',
  );
  check((await idOf('box')) > old, 'the ids of the new card are new');
  await send('DOM.disable');
  await evaluate(`view.reload()`);
  await waitFor(`loads === 3`, 'the third load');
  same(await evaluate(`updates`), 1, 'no event while the domain is disabled');
  await evaluate(`view.remove()`);
  await waitFor(`view.inspectedCard === undefined`, 'the end of the card');
  await evaluate(`cdp.dispose()`);
  same(await evaluate(`'inspector' in view`), false, 'the view is as before');
  same(await evaluate(`errors`), [], 'no error event of the view');
}

async function run(): Promise<void> {
  checkIsolation();
  await waitFor(`loads === 1`, 'the card');
  same(
    await evaluate(
      `performance.getEntriesByType('resource').filter(({ name }) => name.includes('/cdp/')).length`,
    ),
    0,
    'a view loads nothing of the entry',
  );
  same(await inspectorFiles(), 0, 'and its engine\'s Worker nothing either');
  await evaluate(`openSession()`);
  await send('DOM.enable');
  same(await inspectorFiles(), 0, 'nor for a session that has asked nothing');
  await send('DOM.getDocument');
  same(await inspectorFiles(), 1, 'the first question loads one file there');
  await checkDom();
  await checkCss();
  await checkMoment();
  await checkOverlay();
  await checkScreenshot();
  await checkEnd();
}

await runCheckPage({
  name: 'cdp check',
  needs: ['client/index.js', 'cdp/index.js'],
  html,
  prepare: tapEngineWorkers,
  serve: (url) =>
    url.pathname === '/card.web.bundle'
      ? { text: buffer, type: 'application/octet-stream' }
      : undefined,
  run,
});
