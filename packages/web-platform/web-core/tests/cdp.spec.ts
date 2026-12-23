// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import './jsdom.js';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  rstest,
  test,
} from '@rstest/core';

Object.assign(globalThis, {
  AbortController: window.AbortController,
  AbortSignal: window.AbortSignal,
  Node: globalThis.Node ?? window.Node,
  Element: globalThis.Element ?? window.Element,
  HTMLStyleElement: globalThis.HTMLStyleElement ?? window.HTMLStyleElement,
  CSSRule: globalThis.CSSRule ?? window.CSSRule,
  CSSStyleSheet: globalThis.CSSStyleSheet ?? window.CSSStyleSheet,
  getComputedStyle: globalThis.getComputedStyle
    ?? window.getComputedStyle.bind(window),
  cancelAnimationFrame: globalThis.cancelAnimationFrame
    ?? ((id: number) => clearTimeout(id)),
});
if (!('adoptedStyleSheets' in window.ShadowRoot.prototype)) {
  Object.defineProperty(window.ShadowRoot.prototype, 'adoptedStyleSheets', {
    configurable: true,
    writable: true,
    value: [],
  });
}

rstest.mock('wasm-feature-detect', () => ({
  referenceTypes: async () => true,
  simd: async () => true,
}));

await import('../ts/client/decodeWorker/decode.worker.js');

const {
  CDP_INSPECTOR_STYLE_ATTRIBUTE,
  CDP_OVERLAY_ATTRIBUTE,
  CDPProtocolError,
  getCDPSession,
  LynxCDPSession,
} = await import('../ts/cdp/index.js');
type CDPNode = import('../ts/cdp/index.js').CDPNode;
type LynxCDPSessionType = import('../ts/cdp/index.js').LynxCDPSession;
type SourceRange = import('../ts/cdp/index.js').SourceRange;
const { LynxViewElement } = await import(
  '../ts/client/mainthread/LynxView.js'
);
type LynxViewElementType =
  import('../ts/client/mainthread/LynxView.js').LynxViewElement;

interface RectInput {
  left: number;
  top: number;
  width: number;
  height: number;
}

const setProp = (obj: object, key: string, value: unknown) =>
  Object.defineProperty(obj, key, {
    configurable: true,
    writable: true,
    value,
  });

const makeDOMRect = (rect: RectInput): DOMRect => {
  const right = rect.left + rect.width;
  const bottom = rect.top + rect.height;
  return {
    ...rect,
    x: rect.left,
    y: rect.top,
    right,
    bottom,
    toJSON: () => ({ ...rect, x: rect.left, y: rect.top, right, bottom }),
  } as DOMRect;
};

const stubRect = (el: Element, r: RectInput) =>
  setProp(el, 'getBoundingClientRect', () => makeDOMRect(r));

// Non-zero <lynx-view> (40,30,420x320) + 2px border + 8px padding
// => content viewport { left: 50, top: 40, width: 400, height: 300 } (offset 10,10).
function stubLynxViewBox(view: HTMLElement): void {
  view.style.cssText = 'border:2px solid;padding:8px;';
  stubRect(view, { left: 40, top: 30, width: 420, height: 320 });
}

function createEl<T extends HTMLElement = HTMLElement>(
  tag: string,
  attrs?: Record<string, string>,
): T {
  const el = document.createElement(tag) as T;
  for (const [k, v] of Object.entries(attrs ?? {})) el.setAttribute(k, v);
  return el;
}

// JSDOM parses ShadowRoot <style> CSSOM only when textContent is written after attach.
function appendShadowStyle(
  sr: ShadowRoot,
  css: string,
  attrs?: Record<string, string>,
): HTMLStyleElement {
  const s = createEl<HTMLStyleElement>('style', attrs);
  sr.appendChild(s);
  s.textContent = css;
  return s;
}

function createMountedLynxView(withBox = false) {
  const view = createEl<LynxViewElementType>('lynx-view');
  document.body.appendChild(view);
  if (withBox) stubLynxViewBox(view);
  const shadowRoot = view.shadowRoot ?? view.attachShadow({ mode: 'open' });
  shadowRoot.append(
    createEl('iframe', { style: 'display:none' }),
    createEl('link', {
      rel: 'stylesheet',
      href: 'http://localhost/in_shadow.css',
    }),
  );
  appendShadowStyle(
    shadowRoot,
    '.initial-bundle-rule:not([l-e-name]){color:green;}',
  );
  const page = createEl<HTMLDivElement>('div', { part: 'page' });
  shadowRoot.appendChild(page);
  return { view, shadowRoot, page };
}

function findCDPNode(
  node: CDPNode,
  pred: (n: CDPNode) => boolean,
): CDPNode | undefined {
  if (pred(node)) return node;
  for (const c of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) {
    const hit = findCDPNode(c, pred);
    if (hit) return hit;
  }
  return undefined;
}

function assertUnifiedIds(node: CDPNode): void {
  expect(node.nodeId).toBe(node.backendNodeId);
  for (const c of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) {
    assertUnifiedIds(c);
  }
}

function findRangeInText(text: string, needle: string): SourceRange {
  const start = text.indexOf(needle);
  if (start < 0) throw new Error(`Missing "${needle}" in "${text}"`);
  const toLineColumn = (offset: number) => {
    const prefix = text.slice(0, offset);
    const lastNewline = prefix.lastIndexOf('\n');
    return lastNewline < 0
      ? ([0, offset] as const)
      : ([prefix.split('\n').length - 1, offset - lastNewline - 1] as const);
  };
  const [startLine, startColumn] = toLineColumn(start);
  const [endLine, endColumn] = toLineColumn(start + needle.length);
  return { startLine, startColumn, endLine, endColumn };
}

const expectProtocolError = (p: Promise<unknown>, code: number, msg?: string) =>
  expect(p).rejects.toMatchObject({
    name: 'CDPProtocolError',
    code,
    ...(msg ? { message: expect.stringContaining(msg) } : {}),
  });

const flushMicrotasks = async () => {
  await Promise.resolve();
  await Promise.resolve();
};
const waitNextFrame = () =>
  new Promise<void>((r) =>
    globalThis.requestAnimationFrame(() => setTimeout(r, 0))
  );

describe('@lynx-js/web-core/cdp', () => {
  const sessions: LynxCDPSessionType[] = [];
  const track = (session: LynxCDPSessionType): LynxCDPSessionType => {
    sessions.push(session);
    return session;
  };
  const createTestSession = (withBox = false) => {
    const f = createMountedLynxView(withBox);
    return { ...f, session: track(new LynxCDPSession(f.view)) };
  };
  const queryNode = async (
    s: LynxCDPSessionType,
    pred: (n: CDPNode) => boolean,
    pierce = false,
  ) => {
    const { root } = await s.send('DOM.getDocument', { depth: -1, pierce });
    return { root, node: findCDPNode(root, pred)! };
  };

  afterEach(() => {
    while (sessions.length) sessions.pop()?.dispose();
    document.body.replaceChildren();
    document
      .querySelectorAll(`[${CDP_OVERLAY_ATTRIBUTE}]`)
      .forEach((el) => el.remove());
    rstest.restoreAllMocks();
    rstest.clearAllMocks();
  });

  describe('Session API', () => {
    test('getCDPSession caches per <lynx-view>, recreates after dispose, and supports independent sessions, unknown method errors, and event listeners', async () => {
      const { view, page } = createMountedLynxView();
      page.appendChild(createEl('x-view', { id: 'hero' }));

      expect(view).toBeInstanceOf(LynxViewElement);
      const cached1 = track(getCDPSession(view));
      const independent = track(new LynxCDPSession(view));
      expect(cached1).toBeInstanceOf(LynxCDPSession);
      expect(getCDPSession(view)).toBe(cached1);
      expect(independent).not.toBe(cached1);

      const { node } = await queryNode(
        cached1,
        (n) => n.attributes?.includes('hero') === true,
      );
      expect(node).toBeDefined();

      await expectProtocolError(
        cached1.send('Runtime.evaluate'),
        -32601,
        '\'Runtime.evaluate\' wasn\'t found',
      );

      // on / off event subscription
      await cached1.send('DOM.enable');
      const events: unknown[] = [];
      const unsub = cached1.on('DOM.documentUpdated', (p) => events.push(p));
      view.dispatchEvent(new Event('load'));
      expect(events).toHaveLength(1);
      unsub();
      view.dispatchEvent(new Event('load'));
      expect(events).toHaveLength(1);

      cached1.dispose();
      expect(cached1.isDisposed).toBe(true);
      await expectProtocolError(
        cached1.send('DOM.enable'),
        -32000,
        'Session disposed',
      );

      const cached2 = track(getCDPSession(view));
      expect(cached2).not.toBe(cached1);
      expect(cached2.isDisposed).toBe(false);
      await expect(independent.send('DOM.enable')).resolves.toEqual({});
    });
  });

  describe('DOM Domain', () => {
    test('DOM.getDocument filters shadow plumbing, honors depth/attributes/pierce, unifies IDs, and populates slot distributedNodes', async () => {
      const { shadowRoot, page, session } = createTestSession();
      shadowRoot.appendChild(
        createEl('div', { [CDP_OVERLAY_ATTRIBUTE]: 'true' }),
      );
      appendShadowStyle(shadowRoot, '', {
        [CDP_INSPECTOR_STYLE_ATTRIBUTE]: 'inspector',
      });

      const container = createEl('x-view', {
        class: 'card primary',
        'data-role': 'container',
      });
      const textEl = createEl('x-text');
      const rawText = createEl('raw-text');
      rawText.appendChild(document.createTextNode('Hello Lynx'));
      textEl.appendChild(rawText);

      const host = createEl('x-card');
      const hostSr = host.attachShadow({ mode: 'open' });
      const inner = createEl('div');
      inner.appendChild(createEl('slot'));
      hostSr.appendChild(inner);
      host.appendChild(createEl('x-view', { id: 'slotted-item' }));
      container.append(textEl, host);
      page.appendChild(container);

      const d1 = await session.send('DOM.getDocument');
      expect(d1.root).toMatchObject({
        nodeType: 9,
        nodeName: '#document',
        childNodeCount: 1,
      });
      expect(d1.root.children![0]).toMatchObject({
        localName: 'div',
        attributes: ['part', 'page'],
        childNodeCount: 1,
      });
      expect(d1.root.children![0]!.children).toBeUndefined();
      expect(
        (await session.send('DOM.getDocument', { depth: 0 })).root.children,
      ).toBeUndefined();

      const d2Box = (await session.send('DOM.getDocument', { depth: 2 })).root
        .children![0]!.children![0]!;
      expect(d2Box).toMatchObject({
        localName: 'x-view',
        attributes: ['class', 'card primary', 'data-role', 'container'],
        childNodeCount: 2,
      });
      expect(d2Box.children).toBeUndefined();

      const unpierced = await session.send('DOM.getDocument', {
        depth: -1,
        pierce: false,
      });
      expect(
        findCDPNode(unpierced.root, (n) => n.localName === 'x-card')
          ?.shadowRoots,
      ).toBeUndefined();
      expect(
        findCDPNode(unpierced.root, (n) => n.localName === 'raw-text')
          ?.children?.[0],
      ).toMatchObject({ nodeType: 3, nodeValue: 'Hello Lynx' });

      const { root: pierced } = await session.send('DOM.getDocument', {
        depth: -1,
        pierce: true,
      });
      assertUnifiedIds(pierced);
      const hostNode = findCDPNode(pierced, (n) => n.localName === 'x-card')!;
      const srNode = hostNode.shadowRoots![0]!;
      expect(srNode).toMatchObject({
        nodeType: 11,
        nodeName: '#document-fragment',
        shadowRootType: 'open',
      });
      const slotted = findCDPNode(
        hostNode,
        (n) => n.attributes?.includes('slotted-item') === true,
      )!;
      expect(
        findCDPNode(srNode, (n) => n.localName === 'slot')!.distributedNodes,
      ).toEqual([
        { nodeType: 1, nodeName: 'X-VIEW', backendNodeId: slotted.nodeId },
      ]);
    });

    test('DOM.getNodeForLocation translates content-viewport coords, honors includeUserAgentShadowDOM, skips overlay, and rejects misses', async () => {
      const { shadowRoot, page, session } = createTestSession(true);
      const target = createEl('x-view', { id: 'target-box' });
      const compHost = createEl('x-custom-input', { id: 'input-host' });
      const compSr = compHost.attachShadow({ mode: 'open' });
      const innerInput = createEl('input', { id: 'inner-input' });
      compSr.appendChild(innerInput);
      page.append(target, compHost);

      const overlay = createEl('div', { [CDP_OVERLAY_ATTRIBUTE]: 'true' });
      shadowRoot.appendChild(overlay);
      const srCalls: Array<[number, number]> = [];
      const inCalls: Array<[number, number]> = [];
      // Content (50,50) -> client (100,90); content (180,35) -> client (230,75)
      setProp(shadowRoot, 'elementsFromPoint', (cx: number, cy: number) => {
        srCalls.push([cx, cy]);
        if (cx >= 70 && cx <= 170 && cy >= 60 && cy <= 160) {
          return [overlay, target, page];
        }
        return cx >= 200 && cx <= 320 && cy >= 60 && cy <= 100
          ? [overlay, compHost, page]
          : [];
      });
      setProp(compSr, 'elementsFromPoint', (cx: number, cy: number) => {
        inCalls.push([cx, cy]);
        return cx >= 205 && cx <= 315 && cy >= 65 && cy <= 95
          ? [innerInput]
          : [];
      });

      const { root } = await session.send('DOM.getDocument', {
        depth: -1,
        pierce: true,
      });
      const idOf = (id: string) =>
        findCDPNode(root, (n) => n.attributes?.includes(id) === true)!.nodeId;

      const hit = await session.send('DOM.getNodeForLocation', {
        x: 50,
        y: 50,
      });
      expect(srCalls.at(-1)).toEqual([100, 90]);
      expect(hit).toMatchObject({
        nodeId: idOf('target-box'),
        backendNodeId: idOf('target-box'),
        frameId: expect.stringMatching(/^lynx-frame-\d+$/),
      });

      expect(
        (
          await session.send('DOM.getNodeForLocation', {
            x: 180,
            y: 35,
            includeUserAgentShadowDOM: false,
          })
        ).nodeId,
      ).toBe(idOf('input-host'));
      expect(srCalls.at(-1)).toEqual([230, 75]);

      const hitInner = await session.send('DOM.getNodeForLocation', {
        x: 180,
        y: 35,
        includeUserAgentShadowDOM: true,
      });
      expect(inCalls.at(-1)).toEqual([230, 75]);
      expect(hitInner).toMatchObject({
        nodeId: idOf('inner-input'),
        backendNodeId: idOf('inner-input'),
      });

      await expectProtocolError(
        session.send('DOM.getNodeForLocation', { x: 999, y: 999 }),
        -32000,
        'Could not find node at given location',
      );
    });

    test('DOM.getBoxModel computes content-viewport-relative quads, enforces unified IDs, and rejects display: none, #text, and #document', async () => {
      const { page, session } = createTestSession(true);
      const box = createEl('x-view', {
        id: 'measured-box',
        style:
          'margin:10px 12px 14px 16px;border-style:solid;border-width:2px 3px 4px 5px;padding:6px 7px 8px 9px;',
      });
      stubRect(box, { left: 150, top: 90, width: 200.4, height: 100.6 });
      box.appendChild(document.createTextNode('Text node'));
      const hidden = createEl('x-view', {
        id: 'hidden-box',
        style: 'display:none',
      });
      page.append(box, hidden);

      const { root } = await session.send('DOM.getDocument', { depth: -1 });
      const boxNode = findCDPNode(
        root,
        (n) => n.attributes?.includes('measured-box') === true,
      )!;
      const hiddenNode = findCDPNode(
        root,
        (n) => n.attributes?.includes('hidden-box') === true,
      )!;
      const textNode = boxNode.children![0]!;

      const { model } = await session.send('DOM.getBoxModel', {
        nodeId: boxNode.nodeId,
        backendNodeId: boxNode.backendNodeId,
      });
      expect(model).toEqual({
        border: [100, 50, 300.4, 50, 300.4, 150.6, 100, 150.6],
        padding: [105, 52, 297.4, 52, 297.4, 146.6, 105, 146.6],
        content: [114, 58, 290.4, 58, 290.4, 138.6, 114, 138.6],
        margin: [84, 40, 312.4, 40, 312.4, 164.6, 84, 164.6],
        width: 200,
        height: 101,
      });

      await expectProtocolError(
        session.send('DOM.getBoxModel', {
          nodeId: boxNode.nodeId,
          backendNodeId: boxNode.nodeId + 999,
        }),
        -32000,
        'Could not find node with given id',
      );
      await expectProtocolError(
        session.send('DOM.getBoxModel', { nodeId: hiddenNode.nodeId }),
        -32000,
        'Could not compute box model.',
      );
      await expectProtocolError(
        session.send('DOM.getBoxModel', { nodeId: textNode.nodeId }),
        -32000,
        'Node is not an Element',
      );
      await expectProtocolError(
        session.send('DOM.getBoxModel', { nodeId: root.nodeId }),
        -32000,
        'Node is not an Element',
      );
    });

    test('DOM.disable invalidates unified IDs, hides highlight, and suppresses DOM.documentUpdated', async () => {
      const { view, page, session } = createTestSession();
      const box = createEl('x-view');
      stubRect(box, { left: 10, top: 10, width: 100, height: 50 });
      page.appendChild(box);

      await session.send('DOM.enable');
      const events: unknown[] = [];
      session.on('DOM.documentUpdated', (p) => events.push(p));

      const { node } = await queryNode(
        session,
        (n) => n.localName === 'x-view',
      );
      await session.send('Overlay.highlightNode', {
        nodeId: node.nodeId,
        highlightConfig: { contentColor: { r: 100, g: 150, b: 200, a: 0.5 } },
      });
      expect(document.querySelector(`[${CDP_OVERLAY_ATTRIBUTE}]`)).not
        .toBeNull();

      await session.send('DOM.disable');
      expect(document.querySelector(`[${CDP_OVERLAY_ATTRIBUTE}]`)).toBeNull();
      await expectProtocolError(
        session.send('DOM.getBoxModel', { nodeId: node.nodeId }),
        -32000,
        'Could not find node with given id',
      );
      await expectProtocolError(
        session.send('DOM.getBoxModel', { backendNodeId: node.backendNodeId }),
        -32000,
        'Could not find node with given id',
      );
      view.dispatchEvent(new Event('load'));
      expect(events).toHaveLength(0);
    });

    test('inspector.reset(false) clears stale state silently on teardown; load event emits DOM.documentUpdated once with monotonic IDs', async () => {
      const { view, shadowRoot, page, session } = createTestSession();
      const box1 = createEl('x-view', { id: 'v1' });
      stubRect(box1, { left: 10, top: 10, width: 80, height: 40 });
      page.appendChild(box1);

      await session.send('DOM.enable');
      const docEvents: unknown[] = [];
      session.on('DOM.documentUpdated', (p) => docEvents.push(p));

      const { root: root1, node: node1 } = await queryNode(
        session,
        (n) => n.attributes?.includes('v1') === true,
      );
      const maxOldId = Math.max(root1.nodeId, node1.nodeId);
      await session.send('Overlay.highlightNode', {
        nodeId: node1.nodeId,
        highlightConfig: { contentColor: { r: 255, g: 0, b: 0, a: 0.4 } },
      });

      // 1. Teardown hook clears node IDs and overlay silently
      view.inspector?.reset(false);
      expect(docEvents).toHaveLength(0);
      expect(document.querySelector(`[${CDP_OVERLAY_ATTRIBUTE}]`)).toBeNull();
      await expectProtocolError(
        session.send('DOM.getBoxModel', { nodeId: node1.nodeId }),
        -32000,
        'Could not find node with given id',
      );

      // 2. Mount new [part="page"] + 'load' emits DOM.documentUpdated once with monotonic IDs
      shadowRoot.innerHTML = '';
      const page2 = createEl('div', { part: 'page' });
      const box2 = createEl('x-view', { id: 'v2' });
      stubRect(box2, { left: 20, top: 20, width: 90, height: 50 });
      page2.appendChild(box2);
      shadowRoot.appendChild(page2);
      view.dispatchEvent(new Event('load'));

      expect(docEvents).toEqual([{}]);
      const { root: root2, node: node2 } = await queryNode(
        session,
        (n) => n.attributes?.includes('v2') === true,
      );
      expect(root2.nodeId).toBeGreaterThan(maxOldId);
      expect(node2.nodeId).toBeGreaterThan(maxOldId);

      // 3. Disconnecting <lynx-view> triggers #disposeInstance() -> inspector.reset(false) silently
      await session.send('Overlay.highlightNode', {
        nodeId: node2.nodeId,
        highlightConfig: { contentColor: { r: 0, g: 255, b: 0, a: 0.4 } },
      });
      view.remove();
      await flushMicrotasks();
      expect(docEvents).toHaveLength(1);
      expect(document.querySelector(`[${CDP_OVERLAY_ATTRIBUTE}]`)).toBeNull();
      await expectProtocolError(
        session.send('DOM.getBoxModel', { nodeId: node2.nodeId }),
        -32000,
        'Could not find node with given id',
      );
    });
  });

  describe('CSS Domain & Decode Worker WASM Pipeline', () => {
    test('CSS.enable, CSS.disable, and CSS.getComputedStyleForNode', async () => {
      const { page, session } = createTestSession();
      page.appendChild(
        createEl('x-view', {
          id: 'styled-box',
          style: 'color: rgb(10, 20, 30); margin-top: 12px; display: flex;',
        }),
      );
      await expect(session.send('CSS.enable')).resolves.toEqual({});
      await expect(session.send('CSS.disable')).resolves.toEqual({});
      const { node } = await queryNode(
        session,
        (n) => n.attributes?.includes('styled-box') === true,
      );
      const { computedStyle } = await session.send(
        'CSS.getComputedStyleForNode',
        { nodeId: node.nodeId },
      );
      const map = new Map(computedStyle.map((p) => [p.name, p.value]));
      expect([map.get('color'), map.get('margin-top'), map.get('display')])
        .toEqual(['rgb(10, 20, 30)', '12px', 'flex']);
    });

    test('CSS.createStyleSheet + CSS.setStyleSheetText compiles Lynx CSS via decode.worker + WASM and scopes card vs lazy sheets', async () => {
      const { shadowRoot, page, session } = createTestSession();
      const wrapper = createEl('x-view');
      wrapper.append(
        createEl('x-view', { class: 'item active' }),
        createEl('x-view', {
          class: 'item active lazy-seed',
          'l-e-name': 'lazy.js',
        }),
      );
      page.appendChild(wrapper);

      const lazyStyle = appendShadowStyle(
        shadowRoot,
        '.lazy-seed[l-e-name="lazy.js"]{color:orange;}',
        { name: 'lazy.js' },
      );
      const { styleSheetId: inspectorId } = await session.send(
        'CSS.createStyleSheet',
        {},
      );
      expect(inspectorId).toMatch(/^inspector-stylesheet-\d+$/);
      const inspectorEl = shadowRoot.querySelector(
        `style[${CDP_INSPECTOR_STYLE_ATTRIBUTE}="inspector"]`,
      ) as HTMLStyleElement;

      await session.send('CSS.setStyleSheetText', {
        styleSheetId: inspectorId,
        text: [
          ':root { --theme: #f00; }',
          'view .item.active { width: 150rpx; display: linear; linear-weight: 1; flex: 2; color: var(--theme); }',
        ].join('\n'),
      });

      const compiled = inspectorEl.textContent ?? '';
      expect(compiled).toMatch(/calc\(\s*150\s*\*\s*var\(--rpx-unit\)\s*\)/);
      for (
        const tok of [
          '--lynx-display:linear',
          'display:flex',
          '--lynx-linear-weight:1',
          'x-view',
          '--theme:#f00',
          ':not([l-e-name])',
        ]
      ) expect(compiled).toContain(tok);

      const { root } = await session.send('DOM.getDocument', { depth: -1 });
      const normalId = findCDPNode(
        root,
        (n) =>
          n.attributes?.includes('item active') === true
          && !n.attributes?.includes('l-e-name'),
      )!.nodeId;
      const lazyId = findCDPNode(
        root,
        (n) => n.attributes?.includes('lazy.js') === true,
      )!.nodeId;

      const normalM = await session.send('CSS.getMatchedStylesForNode', {
        nodeId: normalId,
      });
      const lazyM = await session.send('CSS.getMatchedStylesForNode', {
        nodeId: lazyId,
      });
      expect(
        normalM.matchedCSSRules?.find((m) =>
          m.rule.styleSheetId === inspectorId
        )
          ?.rule.origin,
      ).toBe('inspector');
      expect(
        lazyM.matchedCSSRules?.some((m) => m.rule.styleSheetId === inspectorId),
      ).toBe(false);

      const lazySheetId = lazyM.matchedCSSRules!.find((m) =>
        m.rule.selectorList.text.includes('.lazy-seed')
      )!.rule.styleSheetId!;
      expect(lazySheetId).toMatch(/^regular-stylesheet-\d+$/);
      await session.send('CSS.setStyleSheetText', {
        styleSheetId: lazySheetId,
        text: 'view .item { padding: 12rpx; }',
      });
      expect(lazyStyle.textContent).toContain('[l-e-name="lazy.js"]');

      // Detached inspector <style> elements are pruned on document reset rather than retained until dispose
      const removeSpy = rstest.spyOn(inspectorEl, 'remove');
      shadowRoot.innerHTML = '';
      session.lynxView.dispatchEvent(new Event('load'));
      removeSpy.mockClear();
      session.dispose();
      expect(removeSpy).not.toHaveBeenCalled();
    });

    test.each(['inline:1', 'missing-sheet'])(
      'CSS.setStyleSheetText rejects invalid sheet ID %s',
      async (styleSheetId) => {
        const { session } = createTestSession();
        await expectProtocolError(
          session.send('CSS.setStyleSheetText', {
            styleSheetId,
            text: '.a{color:red;}',
          }),
          -32000,
          'No style sheet with given id found',
        );
      },
    );

    test('CSS.getMatchedStylesForNode returns only inlineStyle and matchedCSSRules (no range/parsedOk/disabled, ignoring <link>)', async () => {
      const { shadowRoot, page, session } = createTestSession();
      // Give the <link rel="stylesheet"> a real CSSStyleSheet to prove it is NOT indexed
      const linkEl = shadowRoot.querySelector('link[rel="stylesheet"]')!;
      const uaSrc = createEl<HTMLStyleElement>('style');
      document.head.appendChild(uaSrc);
      uaSrc.textContent = '.field{letter-spacing:2px;}';
      setProp(linkEl, 'sheet', uaSrc.sheet);
      uaSrc.remove();

      appendShadowStyle(
        shadowRoot,
        '.ancestor:not([l-e-name]){font-size:16px;}\n.field:not([l-e-name]){color:navy;}',
      );
      const ancestor = createEl('x-view', { class: 'ancestor' });
      ancestor.appendChild(
        createEl('x-input', { class: 'field', style: 'margin-top: 8px;' }),
      );
      page.appendChild(ancestor);

      const { styleSheetId: inspectorId } = await session.send(
        'CSS.createStyleSheet',
        {},
      );
      await session.send('CSS.setStyleSheetText', {
        styleSheetId: inspectorId,
        text: '.field { width: 240rpx; display: linear; }',
      });

      const { node } = await queryNode(
        session,
        (n) => n.localName === 'x-input',
      );
      const matched = await session.send('CSS.getMatchedStylesForNode', {
        nodeId: node.nodeId,
      });

      expect(Object.keys(matched).sort()).toEqual([
        'inlineStyle',
        'matchedCSSRules',
      ]);
      expect(matched.inlineStyle?.styleSheetId).toBe(`inline:${node.nodeId}`);
      expect('range' in matched.inlineStyle!).toBe(false);
      expect(matched.inlineStyle?.cssProperties).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'margin-top', value: '8px' }),
        ]),
      );

      const insp = matched.matchedCSSRules!.find(
        (m) => m.rule.styleSheetId === inspectorId,
      )!;
      expect(insp.matchingSelectors).toEqual([0]);
      expect(insp.rule.selectorList).toEqual({
        selectors: [{ text: insp.rule.selectorList.text }],
        text: insp.rule.selectorList.text,
      });
      expect('range' in insp.rule.style).toBe(false);
      expect(insp.rule.style.cssText).toMatch(
        /calc\(\s*240\s*\*\s*var\(--rpx-unit\)\s*\)/,
      );
      expect(insp.rule.style.cssProperties).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'display', value: 'flex' }),
        ]),
      );
      for (const p of insp.rule.style.cssProperties) {
        expect('range' in p).toBe(false);
        expect('parsedOk' in p).toBe(false);
        expect('disabled' in p).toBe(false);
      }
      expect(
        matched.matchedCSSRules?.some((m) =>
          m.rule.selectorList.text.includes('.ancestor')
        ),
      ).toBe(false);
      // <link rel="stylesheet"> user-agent sheet is NOT exposed
      expect(
        matched.matchedCSSRules?.some((m) =>
          m.rule.style.cssText?.includes('letter-spacing')
        ),
      ).toBe(false);
    });

    test('CSS.setStyleTexts transforms Lynx CSS for inlineStyle, inspector sheets, and bundle sheets without double-scoping', async () => {
      const { shadowRoot, page, session } = createTestSession();
      const bundleStyle = appendShadowStyle(
        shadowRoot,
        '.untouched:not([l-e-name]){color:red;}\n.editable:not([l-e-name]){width:10px;}',
      );
      const box = createEl('x-view', { class: 'editable' });
      page.appendChild(box);

      const { node } = await queryNode(
        session,
        (n) => n.localName === 'x-view',
      );
      const inlineId = `inline:${node.nodeId}`;

      await session.send('CSS.setStyleTexts', {
        edits: [{
          styleSheetId: inlineId,
          range: { startLine: 0, startColumn: 0, endLine: 0, endColumn: 0 },
          text: 'width: 200rpx; display: linear;',
        }],
      });
      const style1 = box.getAttribute('style') ?? '';
      expect(style1).toMatch(/calc\(\s*200\s*\*\s*var\(--rpx-unit\)\s*\)/);
      expect(style1).toContain('--lynx-display:linear');

      await session.send('CSS.setStyleTexts', {
        edits: [{
          styleSheetId: inlineId,
          range: findRangeInText(style1, /width\s*:[^;]+;?/.exec(style1)![0]),
          text: 'width: 300rpx;',
        }],
      });
      expect(box.getAttribute('style')).toMatch(
        /calc\(\s*300\s*\*\s*var\(--rpx-unit\)\s*\)/,
      );
      expect(box.getAttribute('style')).toContain('--lynx-display:linear');

      const { styleSheetId: inspectorId } = await session.send(
        'CSS.createStyleSheet',
        {},
      );
      await session.send('CSS.setStyleSheetText', {
        styleSheetId: inspectorId,
        text: '.editable { height: 80rpx; }',
      });
      const inspCss = shadowRoot.querySelector(
        `style[${CDP_INSPECTOR_STYLE_ATTRIBUTE}="inspector"]`,
      )!.textContent ?? '';
      const editInsp = await session.send('CSS.setStyleTexts', {
        edits: [{
          styleSheetId: inspectorId,
          range: findRangeInText(
            inspCss,
            inspCss.slice(inspCss.indexOf('{') + 1, inspCss.lastIndexOf('}')),
          ),
          text: 'height: 160rpx;',
        }],
      });
      expect(editInsp.styles[0]!.cssText).toMatch(
        /calc\(\s*160\s*\*\s*var\(--rpx-unit\)\s*\)/,
      );

      const matched = await session.send('CSS.getMatchedStylesForNode', {
        nodeId: node.nodeId,
      });
      const bundleId = matched.matchedCSSRules!.find(
        (m) =>
          m.rule.origin === 'regular'
          && m.rule.selectorList.text.includes('.editable:not([l-e-name])'),
      )!.rule.styleSheetId!;

      await session.send('CSS.setStyleTexts', {
        edits: [{
          styleSheetId: bundleId,
          range: findRangeInText(bundleStyle.textContent ?? '', 'width:10px;'),
          text: 'width: 120rpx; display: linear;',
        }],
      });
      const updated = bundleStyle.textContent ?? '';
      expect(updated).toMatch(/calc\(\s*120\s*\*\s*var\(--rpx-unit\)\s*\)/);
      expect(updated).toContain('--lynx-display:linear');
      expect(updated).toContain('.untouched:not([l-e-name])');
      expect(updated).not.toContain(':not([l-e-name]):not([l-e-name])');
    });

    test.each([
      [
        'out-of-bounds SourceRange',
        (id: string) => ({
          styleSheetId: id,
          range: { startLine: 99, startColumn: 0, endLine: 99, endColumn: 5 },
          text: 'color: black;',
        }),
        -32602,
      ],
      [
        'non-existent styleSheetId',
        () => ({
          styleSheetId: 'non-existent-sheet',
          range: { startLine: 0, startColumn: 0, endLine: 0, endColumn: 0 },
          text: 'color: red;',
        }),
        -32000,
      ],
    ])(
      'CSS.setStyleTexts rolls back transactionally on %s',
      async (_label, badEdit, code) => {
        const { page, session } = createTestSession();
        const box = createEl('x-view', { style: 'color: blue;' });
        page.appendChild(box);
        const { node } = await queryNode(
          session,
          (n) => n.localName === 'x-view',
        );
        const { styleSheetId } = await session.send('CSS.createStyleSheet', {});
        const zeroRange = {
          startLine: 0,
          startColumn: 0,
          endLine: 0,
          endColumn: 0,
        };

        await expectProtocolError(
          session.send('CSS.setStyleTexts', {
            edits: [
              {
                styleSheetId: `inline:${node.nodeId}`,
                range: zeroRange,
                text: 'opacity: 0.5; ',
              },
              badEdit(styleSheetId),
            ],
          }),
          code,
        );
        expect(box.getAttribute('style')).toBe('color: blue;');
      },
    );

    test('CSSDomain lazily materializes rules, reuses cached rules across queries, and invalidates on style & adoptedStyleSheets mutations', async () => {
      const { shadowRoot, page, session } = createTestSession();
      const styleEl = appendShadowStyle(
        shadowRoot,
        '.unmatched-rule{color:red;}\n.cached-hit{color:teal;}',
      );
      page.appendChild(createEl('x-view', { class: 'cached-hit' }));
      const { node } = await queryNode(
        session,
        (n) => n.localName === 'x-view',
      );

      const unmatchedRule = styleEl.sheet!.cssRules[0] as CSSStyleRule;
      const origStyle = unmatchedRule.style;
      const unmatchedStyleGetter = rstest.fn(() => origStyle);
      Object.defineProperty(unmatchedRule, 'style', {
        configurable: true,
        get: unmatchedStyleGetter,
      });

      const m1 = await session.send('CSS.getMatchedStylesForNode', {
        nodeId: node.nodeId,
      });
      const m2 = await session.send('CSS.getMatchedStylesForNode', {
        nodeId: node.nodeId,
      });
      expect(unmatchedStyleGetter).not.toHaveBeenCalled();
      expect(m2.matchedCSSRules![0]!.rule).toBe(m1.matchedCSSRules![0]!.rule);

      const hasCss = async (needle: string) =>
        (
          await session.send('CSS.getMatchedStylesForNode', {
            nodeId: node.nodeId,
          })
        ).matchedCSSRules!.some((m) => m.rule.style.cssText?.includes(needle));

      styleEl.textContent = '.cached-hit{color:magenta;}';
      expect(await hasCss('magenta')).toBe(true);

      appendShadowStyle(shadowRoot, '.cached-hit{opacity:0.5;}');
      expect(await hasCss('0.5')).toBe(true);

      const adoptedSrc = createEl<HTMLStyleElement>('style');
      document.head.appendChild(adoptedSrc);
      adoptedSrc.textContent = '.cached-hit{z-index:9;}';
      const adoptedSheet = adoptedSrc.sheet!;
      adoptedSrc.remove();
      setProp(shadowRoot, 'adoptedStyleSheets', [adoptedSheet]);
      expect(await hasCss('z-index')).toBe(true);
    });
  });

  describe('Overlay Domain', () => {
    function setupOverlayBox() {
      const f = createTestSession(true);
      const box = createEl('x-view', {
        id: 'hero',
        class: 'card active',
        style: 'margin:4px;border:2px solid;padding:6px;',
      });
      let rect: RectInput = { left: 100, top: 100, width: 120, height: 80 };
      setProp(box, 'getBoundingClientRect', () => makeDOMRect(rect));
      f.page.appendChild(box);
      const setRect = (nextRect: RectInput): void => {
        rect = nextRect;
      };
      return { ...f, box, setRect };
    }

    test('Overlay.highlightNode anchors to <lynx-view> content viewport, renders reused polygon & text nodes, and clears on hideHighlight / disable', async () => {
      const { session } = setupOverlayBox();
      await expect(session.send('Overlay.enable')).resolves.toEqual({});
      const { node } = await queryNode(
        session,
        (n) => n.attributes?.includes('hero') === true,
      );

      await session.send('Overlay.highlightNode', {
        nodeId: node.nodeId,
        highlightConfig: {
          showInfo: true,
          contentColor: { r: 111, g: 168, b: 220, a: 0.66 },
          borderColor: { r: 255, g: 229, b: 153, a: 0.66 },
        },
      });

      const svg = document.querySelector(
        `svg[${CDP_OVERLAY_ATTRIBUTE}="true"]`,
      ) as SVGSVGElement;
      expect(svg).not.toBeNull();
      expect(svg.style).toMatchObject({
        position: 'fixed',
        left: '50px',
        top: '40px',
        width: '400px',
        height: '300px',
      });
      const [polygon, outline] = [...svg.querySelectorAll('polygon')];
      expect(polygon?.getAttribute('fill')).toBe('rgba(111, 168, 220, 0.66)');
      expect(polygon?.getAttribute('points')).toBe(
        '58 68 162 68 162 132 58 132',
      );
      expect(outline?.getAttribute('fill')).toBe('none');
      expect(outline?.getAttribute('stroke')).toBe(
        'rgba(255, 229, 153, 0.66)',
      );
      expect(outline?.getAttribute('points')).toBe(
        '50 60 170 60 170 140 50 140',
      );
      const label = svg.querySelector('text');
      expect(label?.textContent).toBe('x-view 120 × 80');

      await expect(session.send('Overlay.hideHighlight')).resolves.toEqual({});
      expect(document.querySelector(`[${CDP_OVERLAY_ATTRIBUTE}]`)).toBeNull();

      // Highlight by backendNodeId without showInfo and clear via Overlay.disable
      await session.send('Overlay.highlightNode', {
        backendNodeId: node.backendNodeId,
        highlightConfig: { contentColor: { r: 20, g: 30, b: 40, a: 0.5 } },
      });
      const nextSvg = document.querySelector(
        `svg[${CDP_OVERLAY_ATTRIBUTE}="true"]`,
      )!;
      expect(nextSvg.querySelector('polygon')?.getAttribute('fill')).toBe(
        'rgba(20, 30, 40, 0.5)',
      );
      expect(nextSvg.querySelector('text')).toBeNull();
      await expect(session.send('Overlay.disable')).resolves.toEqual({});
      expect(document.querySelector(`[${CDP_OVERLAY_ATTRIBUTE}]`)).toBeNull();
    });

    test('Overlay.highlightNode reuses SVG nodes across RAF frames, tracks padding/rect/viewport changes, and cleans up on detach', async () => {
      const { view, box, session, setRect } = setupOverlayBox();
      const { node } = await queryNode(
        session,
        (n) => n.attributes?.includes('hero') === true,
      );
      await session.send('Overlay.highlightNode', {
        nodeId: node.nodeId,
        highlightConfig: {
          showInfo: true,
          contentColor: { r: 111, g: 168, b: 220, a: 0.66 },
        },
      });
      const svg = document.querySelector(
        `svg[${CDP_OVERLAY_ATTRIBUTE}="true"]`,
      ) as SVGSVGElement;
      const [polygon, outline] = [...svg.querySelectorAll('polygon')];
      const label = svg.querySelector('text')!;

      // Padding change without outer rect change is picked up on next frame while reusing nodes
      box.style.padding = '10px';
      await waitNextFrame();
      expect(svg.querySelectorAll('polygon')[0]).toBe(polygon);
      expect(svg.querySelectorAll('polygon')[1]).toBe(outline);
      expect(svg.querySelector('text')).toBe(label);
      expect(polygon?.getAttribute('points')).toBe(
        '62 72 158 72 158 128 62 128',
      );

      // Element rect moves -> updates reused polygon & label attributes
      setRect({ left: 100, top: 60, width: 140, height: 90 });
      await waitNextFrame();
      expect(polygon?.getAttribute('points')).toBe(
        '62 32 178 32 178 98 62 98',
      );
      expect(outline?.getAttribute('points')).toBe(
        '50 20 190 20 190 110 50 110',
      );
      expect(label.textContent).toBe('x-view 140 × 90');

      // <lynx-view> rect shifts -> updates SVG viewport anchor & relative points
      stubRect(view, { left: 90, top: 60, width: 420, height: 320 });
      await waitNextFrame();
      expect(svg.style.left).toBe('100px');
      expect(svg.style.top).toBe('70px');
      expect(outline?.getAttribute('points')).toBe(
        '0 -10 140 -10 140 80 0 80',
      );

      // Disconnecting the target element automatically cleans up RAF and removes SVG
      box.remove();
      await waitNextFrame();
      expect(document.querySelector(`[${CDP_OVERLAY_ATTRIBUTE}]`)).toBeNull();
    });
  });

  describe('Page Domain', () => {
    interface MockTrack {
      readyState: 'live' | 'ended';
      stop: ReturnType<typeof rstest.fn>;
      cropTo?: ReturnType<typeof rstest.fn>;
      addEventListener: (t: string, cb: () => void) => void;
      removeEventListener: (t: string, cb: () => void) => void;
      triggerEnded: () => void;
    }

    function createMockStream(opts?: {
      withCropTo?: boolean;
      cropToImpl?: (target: unknown) => Promise<void>;
    }): { stream: MediaStream; track: MockTrack } {
      const listeners = new Set<() => void>();
      const track: MockTrack = {
        readyState: 'live',
        stop: rstest.fn(() => {
          track.readyState = 'ended';
        }),
        ...(opts?.withCropTo === false
          ? {}
          : { cropTo: rstest.fn(opts?.cropToImpl ?? (async () => undefined)) }),
        addEventListener: (type, callback) => {
          if (type === 'ended') {
            listeners.add(callback);
          }
        },
        removeEventListener: (type, callback) => {
          if (type === 'ended') {
            listeners.delete(callback);
          }
        },
        triggerEnded: () => {
          track.readyState = 'ended';
          for (const cb of [...listeners]) cb();
        },
      };
      return {
        stream: {
          getTracks: () => [track],
          getVideoTracks: () => [track],
        } as unknown as MediaStream,
        track,
      };
    }

    const savedDescs: Array<[object, string, PropertyDescriptor | undefined]> =
      [];
    beforeEach(() => {
      savedDescs.length = 0;
      for (
        const [obj, key] of [
          [globalThis.navigator, 'mediaDevices'],
          [globalThis, 'CropTarget'],
          [window, 'innerWidth'],
          [window, 'innerHeight'],
          [window, 'devicePixelRatio'],
        ] as const
      ) savedDescs.push([obj, key, Object.getOwnPropertyDescriptor(obj, key)]);
    });
    afterEach(() => {
      for (const [obj, key, desc] of savedDescs) {
        if (desc) Object.defineProperty(obj, key, desc);
        else delete (obj as Record<string, unknown>)[key];
      }
    });

    function setupCaptureMocks(onDraw?: (...a: unknown[]) => void) {
      setProp(window, 'innerWidth', 1920);
      setProp(window, 'innerHeight', 1080);
      setProp(window, 'devicePixelRatio', 2);

      const cropTargetFromElement = rstest.fn(async (el: Element) => ({ el }));
      setProp(globalThis, 'CropTarget', { fromElement: cropTargetFromElement });
      const createdStreams: Array<{ stream: MediaStream; track: MockTrack }> =
        [];
      const getDisplayMedia = rstest.fn(async () => {
        const entry = createMockStream();
        createdStreams.push(entry);
        return entry.stream;
      });
      setProp(globalThis.navigator, 'mediaDevices', { getDisplayMedia });

      rstest
        .spyOn(window.HTMLMediaElement.prototype, 'readyState', 'get')
        .mockReturnValue(4);
      rstest
        .spyOn(window.HTMLVideoElement.prototype, 'videoWidth', 'get')
        .mockReturnValue(840);
      rstest
        .spyOn(window.HTMLVideoElement.prototype, 'videoHeight', 'get')
        .mockReturnValue(640);
      rstest
        .spyOn(window.HTMLMediaElement.prototype, 'play')
        .mockResolvedValue(undefined);
      rstest
        .spyOn(window.HTMLMediaElement.prototype, 'pause')
        .mockImplementation(() => {});
      setProp(
        window.HTMLVideoElement.prototype,
        'requestVideoFrameCallback',
        (cb: () => void) => setTimeout(cb, 0),
      );
      setProp(
        window.HTMLVideoElement.prototype,
        'cancelVideoFrameCallback',
        (id: number) => clearTimeout(id),
      );

      const drawImage = rstest.fn((...a: unknown[]) => onDraw?.(...a));
      const toDataURL = rstest.fn((mime?: string, q?: number) => {
        const b64 = Buffer.from(`${mime ?? 'image/png'}:${q ?? 'default'}`)
          .toString('base64');
        return `data:${mime ?? 'image/png'};base64,${b64}`;
      });
      const canvases: HTMLCanvasElement[] = [];
      rstest
        .spyOn(window.HTMLCanvasElement.prototype, 'getContext')
        .mockImplementation(function(this: HTMLCanvasElement) {
          canvases.push(this);
          return { drawImage } as unknown as CanvasRenderingContext2D;
        });
      rstest
        .spyOn(window.HTMLCanvasElement.prototype, 'toDataURL')
        .mockImplementation(toDataURL);

      return {
        getDisplayMedia,
        cropTargetFromElement,
        createdStreams,
        drawImage,
        toDataURL,
        canvases,
      };
    }

    test('Page.captureScreenshot crops to <lynx-view> via Region Capture, hides overlay, encodes formats/quality, and scales content-viewport clip', async () => {
      const { view, page, session } = createTestSession(true);
      const box = createEl('x-view');
      stubRect(box, { left: 60, top: 50, width: 100, height: 50 });
      page.appendChild(box);

      const overlayVisibility: string[] = [];
      const mocks = setupCaptureMocks(() => {
        const el = document.querySelector(
          `[${CDP_OVERLAY_ATTRIBUTE}]`,
        ) as HTMLElement | null;
        overlayVisibility.push(
          el ? el.style.getPropertyValue('visibility') : 'none',
        );
      });

      await expect(session.send('Page.enable')).resolves.toEqual({});
      const { node } = await queryNode(
        session,
        (n) => n.localName === 'x-view',
      );
      await session.send('Overlay.highlightNode', {
        nodeId: node.nodeId,
        highlightConfig: { contentColor: { r: 0, g: 128, b: 255, a: 0.4 } },
      });
      const overlayEl = document.querySelector(
        `[${CDP_OVERLAY_ATTRIBUTE}]`,
      ) as HTMLElement;

      const decode = (d: string) => Buffer.from(d, 'base64').toString('utf8');
      const png = await session.send('Page.captureScreenshot');
      expect(mocks.cropTargetFromElement).toHaveBeenCalledWith(view);
      const token = await mocks.cropTargetFromElement.mock.results[0]!.value;
      expect(mocks.createdStreams[0]!.track.cropTo).toHaveBeenCalledWith(token);
      expect(decode(png.data)).toBe('image/png:default');
      expect(overlayVisibility[0]).toBe('hidden');
      expect(overlayEl.style.getPropertyValue('visibility')).toBe('');

      const jpeg = await session.send('Page.captureScreenshot', {
        format: 'jpeg',
        quality: 80,
      });
      expect(mocks.toDataURL).toHaveBeenLastCalledWith('image/jpeg', 0.8);
      expect(decode(jpeg.data)).toBe('image/jpeg:0.8');

      // offset (10,10), scale (2,2), dpr 2 => clip (10,20,100x50 @ 1.5) -> src (40,60,200,100), dest 300x150
      const webp = await session.send('Page.captureScreenshot', {
        format: 'webp',
        quality: 50,
        clip: { x: 10, y: 20, width: 100, height: 50, scale: 1.5 },
      });
      expect(mocks.toDataURL).toHaveBeenLastCalledWith('image/webp', 0.5);
      expect(decode(webp.data)).toBe('image/webp:0.5');
      expect(mocks.canvases.at(-1)).toMatchObject({ width: 300, height: 150 });
      expect(mocks.drawImage).toHaveBeenLastCalledWith(
        expect.anything(),
        40,
        60,
        200,
        100,
        0,
        0,
        300,
        150,
      );
      expect(mocks.getDisplayMedia).toHaveBeenCalledTimes(1);
      expect(mocks.cropTargetFromElement).toHaveBeenCalledTimes(1);
    });

    test('Page.captureScreenshot deduplicates concurrent acquisitions, caches live stream, re-acquires after track end, and stops pending/active tracks on disable or dispose', async () => {
      const { session } = createTestSession(true);
      const mocks = setupCaptureMocks();

      await Promise.all([
        session.send('Page.captureScreenshot'),
        session.send('Page.captureScreenshot'),
      ]);
      expect(mocks.getDisplayMedia).toHaveBeenCalledTimes(1);

      const token = await mocks.cropTargetFromElement.mock.results[0]!.value;
      mocks.createdStreams[0]!.track.readyState = 'ended';
      await session.send('Page.captureScreenshot');
      expect(mocks.getDisplayMedia).toHaveBeenCalledTimes(2);
      expect(mocks.createdStreams[0]!.track.stop).toHaveBeenCalledTimes(1);
      expect(mocks.createdStreams[1]!.track.cropTo).toHaveBeenCalledWith(token);

      mocks.createdStreams[1]!.track.triggerEnded();
      expect(mocks.createdStreams[1]!.track.stop).toHaveBeenCalledTimes(1);
      await session.send('Page.captureScreenshot');
      expect(mocks.getDisplayMedia).toHaveBeenCalledTimes(3);

      await expect(session.send('Page.disable')).resolves.toEqual({});
      expect(mocks.createdStreams[2]!.track.stop).toHaveBeenCalledTimes(1);

      await session.send('Page.captureScreenshot');
      session.dispose();
      expect(mocks.createdStreams[3]!.track.stop).toHaveBeenCalledTimes(1);

      // Disposing while getDisplayMedia is still pending stops the late stream immediately
      const { session: pendingSession } = createTestSession(true);
      let resolvePrompt!: (stream: MediaStream) => void;
      const lateEntry = createMockStream();
      setProp(globalThis.navigator, 'mediaDevices', {
        getDisplayMedia: rstest.fn(
          () =>
            new Promise<MediaStream>((resolve) => {
              resolvePrompt = resolve;
            }),
        ),
      });
      const pendingCapture = pendingSession.send('Page.captureScreenshot');
      pendingSession.dispose();
      resolvePrompt(lateEntry.stream);
      await expectProtocolError(pendingCapture, -32000, 'Session disposed');
      expect(lateEntry.track.stop).toHaveBeenCalledTimes(1);
    });

    test.each([
      [
        'missing mediaDevices',
        () => {
          setProp(globalThis.navigator, 'mediaDevices', undefined);
          return { msg: 'getDisplayMedia' };
        },
      ],
      [
        'missing CropTarget (before getDisplayMedia)',
        () => {
          const gdm = rstest.fn();
          setProp(globalThis.navigator, 'mediaDevices', {
            getDisplayMedia: gdm,
          });
          delete (globalThis as Record<string, unknown>).CropTarget;
          return {
            msg: 'CropTarget',
            verify: () => expect(gdm).not.toHaveBeenCalled(),
          };
        },
      ],
      [
        'denied getDisplayMedia permission',
        () => {
          setProp(globalThis, 'CropTarget', {
            fromElement: rstest.fn(async (el: Element) => ({ el })),
          });
          setProp(globalThis.navigator, 'mediaDevices', {
            getDisplayMedia: rstest.fn(async () => {
              throw new Error('Permission denied');
            }),
          });
          return { msg: 'Permission denied' };
        },
      ],
      [
        'missing track.cropTo (stops acquired track)',
        () => {
          setProp(globalThis, 'CropTarget', {
            fromElement: rstest.fn(async (el: Element) => ({ el })),
          });
          const s = createMockStream({ withCropTo: false });
          setProp(globalThis.navigator, 'mediaDevices', {
            getDisplayMedia: rstest.fn(async () => s.stream),
          });
          return {
            msg: 'cropTo',
            verify: () => expect(s.track.stop).toHaveBeenCalledTimes(1),
          };
        },
      ],
      [
        'failing track.cropTo (stops acquired track)',
        () => {
          setProp(globalThis, 'CropTarget', {
            fromElement: rstest.fn(async (el: Element) => ({ el })),
          });
          const s = createMockStream({
            cropToImpl: async () => {
              throw new Error('Crop rejected');
            },
          });
          setProp(globalThis.navigator, 'mediaDevices', {
            getDisplayMedia: rstest.fn(async () => s.stream),
          });
          return {
            msg: 'Crop rejected',
            verify: () => expect(s.track.stop).toHaveBeenCalledTimes(1),
          };
        },
      ],
    ])('Page.captureScreenshot rejects %s', async (_label, configure) => {
      const { session } = createTestSession(true);
      const { msg, verify } = configure();
      const rejection = session.send('Page.captureScreenshot');
      await expect(rejection).rejects.toBeInstanceOf(CDPProtocolError);
      await expectProtocolError(rejection, -32000, msg);
      verify?.();
    });
  });
});
