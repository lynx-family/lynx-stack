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
  MutationObserver: globalThis.MutationObserver ?? window.MutationObserver,
  getComputedStyle: globalThis.getComputedStyle
    ?? window.getComputedStyle.bind(window),
  cancelAnimationFrame: globalThis.cancelAnimationFrame
    ?? ((id: number) => clearTimeout(id)),
  ResizeObserver: globalThis.ResizeObserver
    ?? class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
});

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
type CDPResponseMessage = import('../ts/cdp/index.js').CDPResponseMessage;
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

const makeDOMRect = (r: RectInput): DOMRect => {
  const right = r.left + r.width, bottom = r.top + r.height;
  return {
    ...r,
    x: r.left,
    y: r.top,
    right,
    bottom,
    toJSON: () => ({ ...r, x: r.left, y: r.top, right, bottom }),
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
  const pos = (off: number) => {
    const pre = text.slice(0, off), nl = pre.lastIndexOf('\n');
    return nl < 0
      ? [0, off] as const
      : [pre.split('\n').length - 1, off - nl - 1] as const;
  };
  const [startLine, startColumn] = pos(start);
  const [endLine, endColumn] = pos(start + needle.length);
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
  const track = (s: LynxCDPSessionType) => (sessions.push(s), s);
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

  describe('Session API & JSON-RPC Transport', () => {
    test('getCDPSession caches per <lynx-view>, recreates after dispose, and allows independent sessions', async () => {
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

    test('handleMessage dispatches JSON string & object requests and streams to onMessage', async () => {
      const { session } = createTestSession();
      const received: string[] = [];
      const unsubscribe = session.onMessage((m) => received.push(m));

      const strResp = await session.handleMessage(
        JSON.stringify({ id: 1, method: 'DOM.enable', sessionId: 's-1' }),
      );
      expect(JSON.parse(strResp)).toEqual({
        id: 1,
        result: {},
        sessionId: 's-1',
      });

      const objResp: CDPResponseMessage = await session.handleMessage({
        id: 2,
        method: 'DOM.getDocument',
        params: { depth: 0 },
      });
      expect(objResp.id).toBe(2);
      expect(objResp.error).toBeUndefined();
      expect((objResp.result as { root: CDPNode }).root.nodeType).toBe(9);
      expect(received).toHaveLength(2);

      unsubscribe();
      await session.handleMessage({ id: 3, method: 'CSS.enable' });
      expect(received).toHaveLength(2);
    });

    test.each([
      [
        'invalid JSON (-32700)',
        '{bad',
        { id: 0, error: { code: -32700, message: 'Parse error' } },
      ],
      [
        'invalid object (-32600)',
        { id: 3 } as unknown as string,
        { id: 3, error: { code: -32600, message: 'Invalid Request' } },
      ],
      [
        'invalid JSON string (-32600)',
        JSON.stringify({ id: 4, params: {} }),
        { id: 4, error: { code: -32600, message: 'Invalid Request' } },
      ],
      [
        'unknown method (-32601)',
        { id: 5, method: 'Runtime.evaluate' } as unknown as string,
        {
          id: 5,
          error: {
            code: -32601,
            message: '\'Runtime.evaluate\' wasn\'t found',
          },
        },
      ],
    ])(
      'handleMessage returns JSON-RPC error for %s',
      async (_label, input, expected) => {
        const { session } = createTestSession();
        const raw = await session.handleMessage(input);
        expect(typeof raw === 'string' ? JSON.parse(raw) : raw).toEqual(
          expected,
        );
      },
    );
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

    test.each([-2, 1.5, Number.NaN])(
      'DOM.getDocument rejects invalid depth %s',
      async (depth) => {
        const { session } = createTestSession();
        await expectProtocolError(
          session.send('DOM.getDocument', { depth }),
          -32602,
        );
      },
    );

    test('DOM.getNodeForLocation translates content-viewport coords, honors ignorePointerEventsNone & includeUserAgentShadowDOM, and ignores overlay', async () => {
      const { shadowRoot, page, session } = createTestSession(true);
      const target = createEl('x-view', { id: 'target-box' });
      const pointerNone = createEl('x-view', {
        id: 'glass-overlay',
        style: 'pointer-events:none',
      });
      const compHost = createEl('x-custom-input', { id: 'input-host' });
      const compSr = compHost.attachShadow({ mode: 'open' });
      const innerInput = createEl('input', { id: 'inner-input' });
      compSr.appendChild(innerInput);
      page.append(target, pointerNone, compHost);

      const overlay = createEl('div', { [CDP_OVERLAY_ATTRIBUTE]: 'true' });
      shadowRoot.appendChild(overlay);
      const peSel = `style[${CDP_INSPECTOR_STYLE_ATTRIBUTE}="true"]`;
      const srCalls: Array<[number, number]> = [];
      const inCalls: Array<[number, number]> = [];
      // Content (50,50) -> client (100,90); content (180,35) -> client (230,75)
      setProp(shadowRoot, 'elementsFromPoint', (cx: number, cy: number) => {
        srCalls.push([cx, cy]);
        if (cx >= 70 && cx <= 170 && cy >= 60 && cy <= 160) {
          return shadowRoot.querySelector(peSel)
            ? [overlay, pointerNone, target, page]
            : [overlay, target, page];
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
        ignorePointerEventsNone: false,
      });
      expect(srCalls.at(-1)).toEqual([100, 90]);
      expect(hit).toMatchObject({
        nodeId: idOf('target-box'),
        backendNodeId: idOf('target-box'),
        frameId: expect.stringMatching(/^lynx-frame-\d+$/),
      });

      const hitPE = await session.send('DOM.getNodeForLocation', {
        x: 50,
        y: 50,
        ignorePointerEventsNone: true,
      });
      expect(hitPE).toMatchObject({
        nodeId: idOf('glass-overlay'),
        backendNodeId: idOf('glass-overlay'),
      });
      expect(shadowRoot.querySelector(peSel)).toBeNull();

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
    });

    test.each([
      ['out of bounds', { x: 999, y: 999 }, -32000],
      ['NaN coordinate', { x: Number.NaN, y: 10 }, -32602],
      ['Infinity coordinate', { x: 10, y: Number.POSITIVE_INFINITY }, -32602],
    ])('DOM.getNodeForLocation rejects %s', async (_label, coords, code) => {
      const { shadowRoot, session } = createTestSession(true);
      setProp(shadowRoot, 'elementsFromPoint', () => []);
      await expectProtocolError(
        session.send('DOM.getNodeForLocation', coords),
        code,
      );
    });

    test('DOM.getBoxModel computes content-viewport-relative quads and enforces unified nodeId/backendNodeId', async () => {
      const { page, session } = createTestSession(true);
      const box = createEl('x-view', {
        id: 'measured-box',
        style:
          'margin:10px 12px 14px 16px;border-style:solid;border-width:2px 3px 4px 5px;padding:6px 7px 8px 9px;',
      });
      stubRect(box, { left: 150, top: 90, width: 200.4, height: 100.6 });
      page.appendChild(box);

      const { node } = await queryNode(
        session,
        (n) => n.attributes?.includes('measured-box') === true,
      );
      const { model } = await session.send('DOM.getBoxModel', {
        nodeId: node.nodeId,
        backendNodeId: node.backendNodeId,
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
          nodeId: node.nodeId,
          backendNodeId: node.nodeId + 999,
        }),
        -32000,
        'Could not find node with given id',
      );
    });

    test('DOM.getBoxModel handles display: contents and Text via Range, and rejects display: none & #document', async () => {
      const { page, session } = createTestSession(true);
      const hidden = createEl('x-view', {
        id: 'hidden-box',
        style: 'display:none',
      });
      const contents = createEl('x-view', {
        id: 'contents-box',
        style: 'display:contents',
      });
      stubRect(contents, { left: 0, top: 0, width: 0, height: 0 });
      contents.appendChild(document.createTextNode('Text range'));
      page.append(hidden, contents);

      rstest.spyOn(document, 'createRange').mockImplementation(() => {
        let sel: Node | null = null;
        return {
          selectNodeContents: (n: Node) => (sel = n),
          getBoundingClientRect: () =>
            sel === contents
              ? makeDOMRect({ left: 80, top: 80, width: 80, height: 20 })
              : makeDOMRect({ left: 85, top: 82, width: 60, height: 16 }),
        } as unknown as Range;
      });

      const { root } = await session.send('DOM.getDocument', { depth: -1 });
      const hiddenNode = findCDPNode(
        root,
        (n) => n.attributes?.includes('hidden-box') === true,
      )!;
      const contentsNode = findCDPNode(
        root,
        (n) => n.attributes?.includes('contents-box') === true,
      )!;

      await expectProtocolError(
        session.send('DOM.getBoxModel', { nodeId: hiddenNode.nodeId }),
        -32000,
      );
      await expectProtocolError(
        session.send('DOM.getBoxModel', { nodeId: root.nodeId }),
        -32000,
      );
      expect(
        (await session.send('DOM.getBoxModel', { nodeId: contentsNode.nodeId }))
          .model,
      ).toMatchObject({
        content: [30, 40, 110, 40, 110, 60, 30, 60],
        width: 80,
        height: 20,
      });
      expect(
        (
          await session.send('DOM.getBoxModel', {
            nodeId: contentsNode.children![0]!.nodeId,
          })
        ).model,
      ).toMatchObject({
        content: [35, 42, 95, 42, 95, 58, 35, 58],
        width: 60,
        height: 16,
      });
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
      const wireMessages: string[] = [];
      session.on('DOM.documentUpdated', (p) => docEvents.push(p));
      session.onMessage((raw) => wireMessages.push(raw));

      const { styleSheetId } = await session.send('CSS.createStyleSheet', {});
      await session.send('CSS.setStyleSheetText', {
        styleSheetId,
        text:
          '@font-face { font-family: "R"; src: url("https://example.com/r.woff2"); }',
      });
      expect(view.querySelector('style[data-lynx-cdp-fontface]')).not
        .toBeNull();

      const { root: root1, node: node1 } = await queryNode(
        session,
        (n) => n.attributes?.includes('v1') === true,
      );
      const maxOldId = Math.max(root1.nodeId, node1.nodeId);
      await session.send('Overlay.highlightNode', {
        nodeId: node1.nodeId,
        highlightConfig: { contentColor: { r: 255, g: 0, b: 0, a: 0.4 } },
      });

      // 1. Teardown hook clears node IDs, overlay, and @font-face silently
      view.inspector?.reset(false);
      expect(docEvents).toHaveLength(0);
      expect(document.querySelector(`[${CDP_OVERLAY_ATTRIBUTE}]`)).toBeNull();
      expect(view.querySelector('style[data-lynx-cdp-fontface]')).toBeNull();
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

      expect(docEvents).toHaveLength(1);
      expect(wireMessages.map((m) => JSON.parse(m))).toEqual([
        { method: 'DOM.documentUpdated', params: {} },
      ]);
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

    test('CSS.createStyleSheet + CSS.setStyleSheetText compiles Lynx CSS via decode.worker + WASM, syncs @font-face, and scopes card vs lazy sheets', async () => {
      const { view, shadowRoot, page, session } = createTestSession();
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
          '@font-face { font-family: "LynxFont"; src: url("https://example.com/lynx.woff2"); }',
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

      const ffSel = `style[data-lynx-cdp-fontface="${inspectorId}"]`;
      expect(view.querySelector(ffSel)?.textContent).toContain('LynxFont');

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

      await session.send('CSS.setStyleSheetText', {
        styleSheetId: inspectorId,
        text: 'view .item { color: green; }',
      });
      expect(view.querySelector(ffSel)).toBeNull();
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
        );
      },
    );

    test('CSS.getMatchedStylesForNode returns only inlineStyle and matchedCSSRules without SourceRange', async () => {
      const { shadowRoot, page, session } = createTestSession();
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
      }
      expect(
        matched.matchedCSSRules?.some((m) =>
          m.rule.selectorList.text.includes('.ancestor')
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

      // 1. Inline edit + partial range splice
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

      // 2. Inspector sheet edit via <style>.textContent SourceRange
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

      // 3. Bundle <style> edit without double-scoping untouched rules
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

    test('CSSDomain caches sheets, lazily materializes matched rules, and invalidates on style & adoptedStyleSheets mutations', async () => {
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
      const qsaSpy = rstest.spyOn(shadowRoot, 'querySelectorAll');

      const m1 = await session.send('CSS.getMatchedStylesForNode', {
        nodeId: node.nodeId,
      });
      const m2 = await session.send('CSS.getMatchedStylesForNode', {
        nodeId: node.nodeId,
      });
      expect(unmatchedStyleGetter).not.toHaveBeenCalled();
      expect(qsaSpy).toHaveBeenCalledTimes(1);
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
      const scrollView = createEl('x-scroll-view');
      const scrollShadow = scrollView.shadowRoot
        ?? scrollView.attachShadow({ mode: 'open' });
      if (!scrollShadow.querySelector('slot')) {
        scrollShadow.appendChild(createEl('slot'));
      }
      const box = createEl('x-view', {
        id: 'hero',
        class: 'card active',
        style: 'margin:4px;border:2px solid;padding:6px;',
      });
      let rect: RectInput = { left: 100, top: 100, width: 120, height: 80 };
      setProp(box, 'getBoundingClientRect', () => makeDOMRect(rect));
      scrollView.appendChild(box);
      f.page.appendChild(scrollView);
      return { ...f, scrollShadow, box, setRect: (r: RectInput) => (rect = r) };
    }

    test('Overlay.highlightNode anchors to <lynx-view> content viewport, renders relative SVG layers & tooltip, and clears on hideHighlight / disable', async () => {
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
          paddingColor: { r: 147, g: 196, b: 125, a: 0.55 },
          borderColor: { r: 255, g: 229, b: 153, a: 0.66 },
          marginColor: { r: 246, g: 178, b: 107, a: 0.66 },
        },
      });

      const container = document.querySelector(
        `[${CDP_OVERLAY_ATTRIBUTE}="true"]`,
      ) as HTMLElement;
      expect(container.style).toMatchObject({
        position: 'fixed',
        left: '50px',
        top: '40px',
        width: '400px',
        height: '300px',
      });
      const svg = container.querySelector('svg')!;
      const layer = (k: string) =>
        svg.querySelector(`path[data-lynx-cdp-layer="${k}"]`)!;
      expect(layer('margin').getAttribute('fill')).toBe(
        'rgba(246, 178, 107, 0.66)',
      );
      expect(layer('border').getAttribute('fill')).toBe(
        'rgba(255, 229, 153, 0.66)',
      );
      expect(layer('padding').getAttribute('fill')).toBe(
        'rgba(147, 196, 125, 0.55)',
      );
      expect(layer('content').getAttribute('fill')).toBe(
        'rgba(111, 168, 220, 0.66)',
      );
      expect(layer('content').getAttribute('d')).toBe(
        'M 58 68 L 162 68 L 162 132 L 58 132 Z',
      );
      const tooltip = svg.querySelector('[data-lynx-cdp-tooltip="true"]')!;
      expect(tooltip.textContent).toContain('x-view#hero.card.active');
      expect(tooltip.textContent).toContain('120 × 80');

      await expect(session.send('Overlay.hideHighlight')).resolves.toEqual({});
      expect(document.querySelector(`[${CDP_OVERLAY_ATTRIBUTE}]`)).toBeNull();

      await session.send('Overlay.highlightNode', {
        backendNodeId: node.backendNodeId,
        highlightConfig: { contentColor: { r: 10, g: 20, b: 30, a: 0.5 } },
      });
      await session.send('Overlay.highlightNode', {
        selector: '#hero',
        highlightConfig: { contentColor: { r: 20, g: 30, b: 40, a: 0.5 } },
      });
      expect(
        document
          .querySelector(
            `[${CDP_OVERLAY_ATTRIBUTE}] path[data-lynx-cdp-layer="content"]`,
          )
          ?.getAttribute('fill'),
      ).toBe('rgba(20, 30, 40, 0.5)');
      await expect(session.send('Overlay.disable')).resolves.toEqual({});
      expect(document.querySelector(`[${CDP_OVERLAY_ATTRIBUTE}]`)).toBeNull();
    });

    test('Overlay.highlightNode dynamically tracks shadow scroll, lynxscroll, resize (with tooltip clamping), and DOM mutations', async () => {
      const { scrollShadow, box, session, setRect } = setupOverlayBox();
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
      const svg = document.querySelector(`[${CDP_OVERLAY_ATTRIBUTE}] svg`)!;
      const contentD = () =>
        svg
          .querySelector('path[data-lynx-cdp-layer="content"]')
          ?.getAttribute('d');

      setRect({ left: 100, top: 60, width: 120, height: 80 });
      scrollShadow.dispatchEvent(new Event('scroll'));
      await waitNextFrame();
      expect(contentD()).toBe('M 58 28 L 162 28 L 162 92 L 58 92 Z');

      setRect({ left: 120, top: 70, width: 120, height: 80 });
      scrollShadow.dispatchEvent(new Event('lynxscroll'));
      await waitNextFrame();
      expect(contentD()).toBe('M 78 38 L 182 38 L 182 102 L 78 102 Z');

      setRect({ left: 360, top: 80, width: 140, height: 90 });
      window.dispatchEvent(new Event('resize'));
      await waitNextFrame();
      expect(contentD()).toBe('M 318 48 L 442 48 L 442 122 L 318 122 Z');
      const tip = svg.querySelector('[data-lynx-cdp-tooltip="true"]')!;
      expect(tip.textContent).toContain('140 × 90');
      const tx = Number(
        /translate\(([^,]+),/.exec(tip.getAttribute('transform') ?? '')![1],
      );
      expect(tx + Number(tip.querySelector('rect')?.getAttribute('width')))
        .toBeLessThanOrEqual(396);

      setRect({ left: 150, top: 90, width: 140, height: 90 });
      box.setAttribute('data-moved', 'true');
      await flushMicrotasks();
      await waitNextFrame();
      expect(contentD()).toBe('M 108 58 L 232 58 L 232 132 L 108 132 Z');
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
        addEventListener: (t, cb) => void (t === 'ended' && listeners.add(cb)),
        removeEventListener: (t, cb) =>
          void (t === 'ended' && listeners.delete(cb)),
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

    test('Page.captureScreenshot caches live stream, re-acquires after track end, and stops tracks on Page.disable / dispose', async () => {
      const { session } = createTestSession(true);
      const mocks = setupCaptureMocks();

      await session.send('Page.captureScreenshot');
      await session.send('Page.captureScreenshot');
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
    });

    test.each([
      ['format', { format: 'gif' as unknown as 'png' }],
      ['quality > 100', { format: 'jpeg' as const, quality: 150 }],
      ['quality < 0', { format: 'jpeg' as const, quality: -5 }],
      ['clip width <= 0', { clip: { x: 0, y: 0, width: 0, height: 100 } }],
      [
        'clip scale <= 0',
        { clip: { x: 0, y: 0, width: 100, height: 100, scale: 0 } },
      ],
    ])(
      'Page.captureScreenshot rejects invalid %s with -32602',
      async (_label, params) => {
        const { session } = createTestSession(true);
        await expectProtocolError(
          session.send('Page.captureScreenshot', params),
          -32602,
        );
      },
    );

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
