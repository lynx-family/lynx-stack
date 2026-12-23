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

// Expose standard browser globals that JSDOM keeps only on `window` or omits.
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

// Register the real decode worker handler before importing TemplateManager / LynxView.
await import('../ts/client/decodeWorker/decode.worker.js');

const {
  CDP_INSPECTOR_STYLE_ATTRIBUTE,
  CDP_OVERLAY_ATTRIBUTE,
  CDPProtocolError,
  createCDPSession,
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

function makeDOMRect(rect: RectInput): DOMRect {
  const right = rect.left + rect.width;
  const bottom = rect.top + rect.height;
  return {
    x: rect.left,
    y: rect.top,
    left: rect.left,
    top: rect.top,
    right,
    bottom,
    width: rect.width,
    height: rect.height,
    toJSON() {
      return {
        x: rect.left,
        y: rect.top,
        left: rect.left,
        top: rect.top,
        right,
        bottom,
        width: rect.width,
        height: rect.height,
      };
    },
  } as DOMRect;
}

function stubRect(el: Element, rect: RectInput): void {
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    writable: true,
    value: () => makeDOMRect(rect),
  });
}

// In JSDOM, a `<style>` inside a ShadowRoot only parses its `CSSStyleSheet`
// when `textContent` is written after the element is attached to the ShadowRoot.
function appendShadowStyle(
  shadowRoot: ShadowRoot,
  cssText: string,
  attrs?: Record<string, string>,
): HTMLStyleElement {
  const style = document.createElement('style');
  for (const [k, v] of Object.entries(attrs ?? {})) {
    style.setAttribute(k, v);
  }
  shadowRoot.appendChild(style);
  style.textContent = cssText;
  return style;
}

function createMountedLynxView(): {
  view: LynxViewElementType;
  shadowRoot: ShadowRoot;
  page: HTMLDivElement;
} {
  const view = document.createElement('lynx-view') as LynxViewElementType;
  document.body.appendChild(view);
  const shadowRoot = view.shadowRoot ?? view.attachShadow({ mode: 'open' });

  // Typical <lynx-view> internal plumbing that DOM.getDocument must filter out
  const iframe = document.createElement('iframe');
  iframe.style.display = 'none';
  shadowRoot.appendChild(iframe);

  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = 'http://localhost/in_shadow.css';
  shadowRoot.appendChild(link);

  appendShadowStyle(
    shadowRoot,
    '.initial-bundle-rule:not([l-e-name]){color:green;}',
  );

  const page = document.createElement('div');
  page.setAttribute('part', 'page');
  shadowRoot.appendChild(page);

  return { view, shadowRoot, page };
}

function findCDPNode(
  node: CDPNode,
  predicate: (candidate: CDPNode) => boolean,
): CDPNode | undefined {
  if (predicate(node)) {
    return node;
  }
  for (const child of node.children ?? []) {
    const found = findCDPNode(child, predicate);
    if (found) return found;
  }
  for (const sr of node.shadowRoots ?? []) {
    const found = findCDPNode(sr, predicate);
    if (found) return found;
  }
  return undefined;
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

function offsetToLineColumn(
  text: string,
  offset: number,
): { line: number; column: number } {
  const prefix = text.slice(0, offset);
  const lastNewline = prefix.lastIndexOf('\n');
  if (lastNewline < 0) {
    return { line: 0, column: offset };
  }
  return {
    line: prefix.split('\n').length - 1,
    column: offset - lastNewline - 1,
  };
}

function findRangeInText(text: string, needle: string): SourceRange {
  const start = text.indexOf(needle);
  if (start < 0) {
    throw new Error(`Could not find "${needle}" in "${text}"`);
  }
  const s = offsetToLineColumn(text, start);
  const e = offsetToLineColumn(text, start + needle.length);
  return {
    startLine: s.line,
    startColumn: s.column,
    endLine: e.line,
    endColumn: e.column,
  };
}

async function waitNextFrame(): Promise<void> {
  await new Promise<void>((resolve) => {
    globalThis.requestAnimationFrame(() => {
      setTimeout(resolve, 0);
    });
  });
}

describe('@lynx-js/web-core/cdp', () => {
  const sessionsToDispose: LynxCDPSessionType[] = [];

  function trackSession(session: LynxCDPSessionType): LynxCDPSessionType {
    sessionsToDispose.push(session);
    return session;
  }

  afterEach(() => {
    while (sessionsToDispose.length > 0) {
      sessionsToDispose.pop()?.dispose();
    }
    document.body.replaceChildren();
    document
      .querySelectorAll(`[${CDP_OVERLAY_ATTRIBUTE}]`)
      .forEach((el) => el.remove());
    rstest.restoreAllMocks();
    rstest.clearAllMocks();
  });

  describe('Augmentation & Session API', () => {
    test('augments <lynx-view> with .cdp and .sendCDPCommand()', async () => {
      const { view, page } = createMountedLynxView();
      const child = document.createElement('x-view');
      child.id = 'hero';
      page.appendChild(child);

      const cdp = trackSession(view.cdp);
      expect(view).toBeInstanceOf(LynxViewElement);
      expect(cdp).toBeInstanceOf(LynxCDPSession);
      expect(view.cdp).toBe(cdp);
      expect(getCDPSession(view)).toBe(cdp);

      const { root } = await view.sendCDPCommand('DOM.getDocument', {
        depth: -1,
      });
      expect(root.nodeName).toBe('#document');
      const hero = findCDPNode(
        root,
        (n) =>
          n.localName === 'x-view'
          && n.attributes?.includes('hero') === true,
      );
      expect(hero).toBeDefined();
    });

    test('getCDPSession recreates session after dispose; createCDPSession creates independent sessions', async () => {
      const { view } = createMountedLynxView();
      const cached1 = trackSession(getCDPSession(view));
      const independent = trackSession(createCDPSession(view));

      expect(independent).not.toBe(cached1);
      expect(view.cdp).toBe(cached1);

      cached1.dispose();
      expect(cached1.isDisposed).toBe(true);
      await expect(cached1.send('DOM.enable')).rejects.toThrow(
        'Session disposed',
      );

      const cached2 = trackSession(getCDPSession(view));
      expect(cached2).not.toBe(cached1);
      expect(cached2.isDisposed).toBe(false);
      expect(view.cdp).toBe(cached2);
      expect(independent.isDisposed).toBe(false);
      await expect(independent.send('DOM.enable')).resolves.toEqual({});
    });

    test('JSON-RPC wire transport (handleMessage / dispatchMessage / onMessage)', async () => {
      const { view } = createMountedLynxView();
      const session = trackSession(createCDPSession(view));
      const receivedRaw: string[] = [];
      const unsubscribe = session.onMessage((msg) => {
        receivedRaw.push(msg);
      });

      const strResp = await session.handleMessage(
        JSON.stringify({ id: 1, method: 'DOM.enable', sessionId: 's-1' }),
      );
      expect(typeof strResp).toBe('string');
      expect(JSON.parse(strResp)).toEqual({
        id: 1,
        result: {},
        sessionId: 's-1',
      });

      const objResp: CDPResponseMessage = await session.dispatchMessage({
        id: 2,
        method: 'DOM.getDocument',
        params: { depth: 0 },
      });
      expect(objResp.id).toBe(2);
      expect(objResp.error).toBeUndefined();
      expect((objResp.result as { root: CDPNode }).root.nodeType).toBe(9);

      const parseErrRaw = await session.handleMessage('{not valid json');
      expect(JSON.parse(parseErrRaw)).toEqual({
        id: 0,
        error: { code: -32700, message: 'Parse error' },
      });

      const invalidReqObj = await session.handleMessage(
        { id: 3 } as unknown as { id: number; method: string },
      );
      expect(invalidReqObj).toEqual({
        id: 3,
        error: { code: -32600, message: 'Invalid Request' },
      });

      const invalidReqStr = await session.handleMessage(
        JSON.stringify({ id: 4, params: {} }),
      );
      expect(JSON.parse(invalidReqStr)).toEqual({
        id: 4,
        error: { code: -32600, message: 'Invalid Request' },
      });

      const unknownResp = await session.handleMessage({
        id: 5,
        method: 'Runtime.evaluate',
      });
      expect(unknownResp).toEqual({
        id: 5,
        error: { code: -32601, message: '\'Runtime.evaluate\' wasn\'t found' },
      });

      expect(receivedRaw).toHaveLength(6);
      unsubscribe();

      await session.handleMessage({ id: 6, method: 'CSS.enable' });
      expect(receivedRaw).toHaveLength(6);
    });
  });

  describe('DOM Domain', () => {
    test('DOM.getDocument filters shadow plumbing, honors depth, attributes, pierce, and slot distributedNodes', async () => {
      const { view, shadowRoot, page } = createMountedLynxView();

      const overlayEl = document.createElement('div');
      overlayEl.setAttribute(CDP_OVERLAY_ATTRIBUTE, 'true');
      shadowRoot.appendChild(overlayEl);

      const inspectorStyle = document.createElement('style');
      inspectorStyle.setAttribute(CDP_INSPECTOR_STYLE_ATTRIBUTE, 'inspector');
      shadowRoot.appendChild(inspectorStyle);

      const container = document.createElement('x-view');
      container.setAttribute('class', 'card primary');
      container.setAttribute('data-role', 'container');

      const textEl = document.createElement('x-text');
      const rawText = document.createElement('raw-text');
      rawText.appendChild(document.createTextNode('Hello Lynx'));
      textEl.appendChild(rawText);
      container.appendChild(textEl);

      const slottedHost = document.createElement('x-card');
      const hostShadow = slottedHost.attachShadow({ mode: 'open' });
      const innerWrapper = document.createElement('div');
      innerWrapper.className = 'shadow-inner';
      const slotEl = document.createElement('slot');
      innerWrapper.appendChild(slotEl);
      hostShadow.appendChild(innerWrapper);

      const slottedChild = document.createElement('x-view');
      slottedChild.setAttribute('id', 'slotted-item');
      slottedHost.appendChild(slottedChild);

      container.appendChild(slottedHost);
      page.appendChild(container);

      const session = trackSession(createCDPSession(view));

      const defaultDoc = await session.send('DOM.getDocument');
      expect(defaultDoc.root.nodeType).toBe(9);
      expect(defaultDoc.root.nodeName).toBe('#document');
      expect(defaultDoc.root.childNodeCount).toBe(1);
      expect(defaultDoc.root.children).toHaveLength(1);
      const pageNode = defaultDoc.root.children![0]!;
      expect(pageNode.localName).toBe('div');
      expect(pageNode.attributes).toEqual(['part', 'page']);
      expect(pageNode.childNodeCount).toBe(1);
      expect(pageNode.children).toBeUndefined();

      const depth0 = await session.send('DOM.getDocument', { depth: 0 });
      expect(depth0.root.childNodeCount).toBe(1);
      expect(depth0.root.children).toBeUndefined();

      const depth2 = await session.send('DOM.getDocument', { depth: 2 });
      const depth2Container = depth2.root.children![0]!.children![0]!;
      expect(depth2Container.localName).toBe('x-view');
      expect(depth2Container.attributes).toEqual([
        'class',
        'card primary',
        'data-role',
        'container',
      ]);
      expect(depth2Container.childNodeCount).toBe(2);
      expect(depth2Container.children).toBeUndefined();

      await expect(
        session.send('DOM.getDocument', { depth: -2 }),
      ).rejects.toMatchObject({ name: 'CDPProtocolError', code: -32602 });

      const unpierced = await session.send('DOM.getDocument', {
        depth: -1,
        pierce: false,
      });
      const unpiercedHost = findCDPNode(
        unpierced.root,
        (n) => n.localName === 'x-card',
      );
      expect(unpiercedHost).toBeDefined();
      expect(unpiercedHost?.shadowRoots).toBeUndefined();

      const rawTextNode = findCDPNode(
        unpierced.root,
        (n) => n.localName === 'raw-text',
      );
      expect(rawTextNode?.children?.[0]?.nodeType).toBe(3);
      expect(rawTextNode?.children?.[0]?.nodeValue).toBe('Hello Lynx');

      const pierced = await session.send('DOM.getDocument', {
        depth: -1,
        pierce: true,
      });
      const piercedHost = findCDPNode(
        pierced.root,
        (n) => n.localName === 'x-card',
      );
      expect(piercedHost?.shadowRoots).toHaveLength(1);
      const srNode = piercedHost!.shadowRoots![0]!;
      expect(srNode.nodeType).toBe(11);
      expect(srNode.nodeName).toBe('#document-fragment');
      expect(srNode.shadowRootType).toBe('open');

      const slotNode = findCDPNode(srNode, (n) => n.localName === 'slot');
      const slottedChildNode = findCDPNode(
        piercedHost!,
        (n) =>
          n.localName === 'x-view'
          && n.attributes?.includes('slotted-item') === true,
      );
      expect(slotNode!.distributedNodes).toEqual([
        {
          nodeType: 1,
          nodeName: 'X-VIEW',
          backendNodeId: slottedChildNode!.backendNodeId,
        },
      ]);
    });

    test('DOM.getNodeForLocation uses elementsFromPoint, pointer-events override, shadow DOM piercing, overlay exclusion, and error handling', async () => {
      const { view, shadowRoot, page } = createMountedLynxView();

      const target = document.createElement('x-view');
      target.id = 'target-box';
      page.appendChild(target);

      const pointerNone = document.createElement('x-view');
      pointerNone.id = 'glass-overlay';
      pointerNone.style.pointerEvents = 'none';
      page.appendChild(pointerNone);

      const compHost = document.createElement('x-custom-input');
      compHost.id = 'input-host';
      const compShadow = compHost.attachShadow({ mode: 'open' });
      const innerInput = document.createElement('input');
      innerInput.id = 'inner-input';
      compShadow.appendChild(innerInput);
      page.appendChild(compHost);

      const cdpOverlay = document.createElement('div');
      cdpOverlay.setAttribute(CDP_OVERLAY_ATTRIBUTE, 'true');
      shadowRoot.appendChild(cdpOverlay);

      const peOverrideSel = `style[${CDP_INSPECTOR_STYLE_ATTRIBUTE}="true"]`;
      Object.defineProperty(shadowRoot, 'elementsFromPoint', {
        configurable: true,
        value: (x: number, y: number) => {
          const overrideActive = Boolean(
            shadowRoot.querySelector(peOverrideSel),
          );
          if (x >= 20 && x <= 120 && y >= 20 && y <= 120) {
            return overrideActive
              ? [cdpOverlay, pointerNone, target, page]
              : [cdpOverlay, target, page];
          }
          if (x >= 150 && x <= 270 && y >= 20 && y <= 60) {
            return [cdpOverlay, compHost, page];
          }
          return [];
        },
      });
      Object.defineProperty(compShadow, 'elementsFromPoint', {
        configurable: true,
        value: (x: number, y: number) =>
          x >= 155 && x <= 265 && y >= 25 && y <= 55 ? [innerInput] : [],
      });

      const session = trackSession(createCDPSession(view));
      const { root } = await session.send('DOM.getDocument', {
        depth: -1,
        pierce: true,
      });

      const targetNode = findCDPNode(
        root,
        (n) => n.attributes?.includes('target-box') === true,
      )!;
      const pointerNoneNode = findCDPNode(
        root,
        (n) => n.attributes?.includes('glass-overlay') === true,
      )!;
      const hostNode = findCDPNode(
        root,
        (n) => n.attributes?.includes('input-host') === true,
      )!;
      const innerInputNode = findCDPNode(
        root,
        (n) => n.attributes?.includes('inner-input') === true,
      )!;

      // Skips [data-lynx-cdp-overlay] and pointer-events: none by default
      const hitNormal = await session.send('DOM.getNodeForLocation', {
        x: 50,
        y: 50,
        ignorePointerEventsNone: false,
      });
      expect(hitNormal.nodeId).toBe(targetNode.nodeId);
      expect(hitNormal.backendNodeId).toBe(targetNode.backendNodeId);
      expect(hitNormal.frameId).toMatch(/^lynx-frame-\d+$/);

      // ignorePointerEventsNone injects temporary override style and cleans it up
      const hitPointerNone = await session.send('DOM.getNodeForLocation', {
        x: 50,
        y: 50,
        ignorePointerEventsNone: true,
      });
      expect(hitPointerNone.nodeId).toBe(pointerNoneNode.nodeId);
      expect(shadowRoot.querySelector(peOverrideSel)).toBeNull();

      // includeUserAgentShadowDOM: false stops at host; true drills into shadowRoot
      const hitHost = await session.send('DOM.getNodeForLocation', {
        x: 180,
        y: 35,
        includeUserAgentShadowDOM: false,
      });
      expect(hitHost.nodeId).toBe(hostNode.nodeId);

      const hitInner = await session.send('DOM.getNodeForLocation', {
        x: 180,
        y: 35,
        includeUserAgentShadowDOM: true,
      });
      expect(hitInner.nodeId).toBe(innerInputNode.nodeId);

      // Out-of-bounds (-32000) and invalid coordinates (-32602)
      await expect(
        session.send('DOM.getNodeForLocation', { x: 999, y: 999 }),
      ).rejects.toMatchObject({ name: 'CDPProtocolError', code: -32000 });
      await expect(
        session.send('DOM.getNodeForLocation', { x: Number.NaN, y: 10 }),
      ).rejects.toMatchObject({ name: 'CDPProtocolError', code: -32602 });
    });

    test('DOM.getBoxModel computes exact quads, handles Text & display: contents, and rejects display: none & #document', async () => {
      const { view, page } = createMountedLynxView();

      const box = document.createElement('x-view');
      box.id = 'measured-box';
      box.style.margin = '10px 12px 14px 16px';
      box.style.borderStyle = 'solid';
      box.style.borderTopWidth = '2px';
      box.style.borderRightWidth = '3px';
      box.style.borderBottomWidth = '4px';
      box.style.borderLeftWidth = '5px';
      box.style.padding = '6px 7px 8px 9px';
      stubRect(box, { left: 100, top: 50, width: 200.4, height: 100.6 });
      page.appendChild(box);

      const hiddenBox = document.createElement('x-view');
      hiddenBox.id = 'hidden-box';
      hiddenBox.style.display = 'none';
      page.appendChild(hiddenBox);

      const contentsBox = document.createElement('x-view');
      contentsBox.id = 'contents-box';
      contentsBox.style.display = 'contents';
      stubRect(contentsBox, { left: 0, top: 0, width: 0, height: 0 });
      contentsBox.appendChild(document.createTextNode('Text range'));
      page.appendChild(contentsBox);

      const rangeSpy = rstest
        .spyOn(document, 'createRange')
        .mockImplementation(() => {
          let selected: Node | null = null;
          return {
            selectNodeContents(node: Node) {
              selected = node;
            },
            getBoundingClientRect() {
              if (selected === contentsBox) {
                return makeDOMRect({
                  left: 30,
                  top: 40,
                  width: 80,
                  height: 20,
                });
              }
              return makeDOMRect({ left: 35, top: 42, width: 60, height: 16 });
            },
          } as unknown as Range;
        });

      const session = trackSession(createCDPSession(view));
      const { root } = await session.send('DOM.getDocument', { depth: -1 });

      const boxNode = findCDPNode(
        root,
        (n) => n.attributes?.includes('measured-box') === true,
      )!;
      const hiddenNode = findCDPNode(
        root,
        (n) => n.attributes?.includes('hidden-box') === true,
      )!;
      const contentsNode = findCDPNode(
        root,
        (n) => n.attributes?.includes('contents-box') === true,
      )!;
      const cdpTextNode = contentsNode.children![0]!;

      const { model } = await session.send('DOM.getBoxModel', {
        nodeId: boxNode.nodeId,
      });
      expect(model.border).toEqual([
        100,
        50,
        300.4,
        50,
        300.4,
        150.6,
        100,
        150.6,
      ]);
      expect(model.padding).toEqual([
        105,
        52,
        297.4,
        52,
        297.4,
        146.6,
        105,
        146.6,
      ]);
      expect(model.content).toEqual([
        114,
        58,
        290.4,
        58,
        290.4,
        138.6,
        114,
        138.6,
      ]);
      expect(model.margin).toEqual([
        84,
        40,
        312.4,
        40,
        312.4,
        164.6,
        84,
        164.6,
      ]);
      expect(model.width).toBe(200);
      expect(model.height).toBe(101);

      await expect(
        session.send('DOM.getBoxModel', { nodeId: hiddenNode.nodeId }),
      ).rejects.toMatchObject({ name: 'CDPProtocolError', code: -32000 });

      await expect(
        session.send('DOM.getBoxModel', { nodeId: root.nodeId }),
      ).rejects.toMatchObject({ name: 'CDPProtocolError', code: -32000 });

      const contentsModel = await session.send('DOM.getBoxModel', {
        nodeId: contentsNode.nodeId,
      });
      expect(contentsModel.model.content).toEqual([
        30,
        40,
        110,
        40,
        110,
        60,
        30,
        60,
      ]);
      expect(contentsModel.model.width).toBe(80);
      expect(contentsModel.model.height).toBe(20);

      const textModel = await session.send('DOM.getBoxModel', {
        nodeId: cdpTextNode.nodeId,
      });
      expect(textModel.model.content).toEqual([
        35,
        42,
        95,
        42,
        95,
        58,
        35,
        58,
      ]);
      expect(textModel.model.width).toBe(60);
      expect(textModel.model.height).toBe(16);

      rangeSpy.mockRestore();
    });

    test('DOM.disable invalidates nodeIds, hides highlight, and suppresses DOM.documentUpdated', async () => {
      const { view, shadowRoot, page } = createMountedLynxView();
      const box = document.createElement('x-view');
      stubRect(box, { left: 10, top: 10, width: 100, height: 50 });
      page.appendChild(box);

      const session = trackSession(createCDPSession(view));
      await session.send('DOM.enable');
      await session.send('Overlay.enable');

      const events: Array<Record<string, never>> = [];
      session.on('DOM.documentUpdated', (params) => events.push(params));

      const { root } = await session.send('DOM.getDocument', { depth: -1 });
      const boxNode = findCDPNode(root, (n) => n.localName === 'x-view')!;

      await session.send('Overlay.highlightNode', {
        nodeId: boxNode.nodeId,
        highlightConfig: {
          contentColor: { r: 100, g: 150, b: 200, a: 0.5 },
        },
      });
      expect(document.querySelector(`[${CDP_OVERLAY_ATTRIBUTE}]`)).not
        .toBeNull();

      await session.send('DOM.disable');
      expect(document.querySelector(`[${CDP_OVERLAY_ATTRIBUTE}]`)).toBeNull();

      await expect(
        session.send('DOM.getBoxModel', { nodeId: boxNode.nodeId }),
      ).rejects.toThrow('Could not find node with given id');

      const nextPage = document.createElement('div');
      nextPage.setAttribute('part', 'page');
      shadowRoot.innerHTML = '';
      shadowRoot.appendChild(nextPage);
      view.dispatchEvent(new Event('load'));
      await flushMicrotasks();

      expect(events).toHaveLength(0);
    });

    test('DOM.documentUpdated fires once per reload (innerHTML + load AND direct [part="page"] replacement), never reuses nodeIds, and clears highlights', async () => {
      const { view, shadowRoot, page } = createMountedLynxView();
      const box1 = document.createElement('x-view');
      box1.id = 'v1';
      stubRect(box1, { left: 10, top: 10, width: 80, height: 40 });
      page.appendChild(box1);

      const session = trackSession(createCDPSession(view));
      await session.send('DOM.enable');

      const docEvents: Array<Record<string, never>> = [];
      session.on('DOM.documentUpdated', (p) => docEvents.push(p));
      const wireMessages: string[] = [];
      session.onMessage((raw) => wireMessages.push(raw));

      const doc1 = await session.send('DOM.getDocument', { depth: -1 });
      const oldRootId = doc1.root.nodeId;
      const oldBoxId = findCDPNode(
        doc1.root,
        (n) => n.attributes?.includes('v1') === true,
      )!.nodeId;
      const maxOldId = Math.max(oldRootId, oldBoxId);

      await session.send('Overlay.highlightNode', {
        nodeId: oldBoxId,
        highlightConfig: { contentColor: { r: 255, g: 0, b: 0, a: 0.4 } },
      });
      expect(document.querySelector(`[${CDP_OVERLAY_ATTRIBUTE}]`)).not
        .toBeNull();

      // Reload path 1: wipe shadowRoot.innerHTML -> mount new [part="page"] -> dispatch 'load'
      shadowRoot.innerHTML = '';
      await flushMicrotasks();
      expect(document.querySelector(`[${CDP_OVERLAY_ATTRIBUTE}]`)).toBeNull();

      const page2 = document.createElement('div');
      page2.setAttribute('part', 'page');
      const box2 = document.createElement('x-view');
      box2.id = 'v2';
      stubRect(box2, { left: 20, top: 20, width: 90, height: 50 });
      page2.appendChild(box2);
      shadowRoot.appendChild(page2);
      await flushMicrotasks();
      view.dispatchEvent(new Event('load'));
      await flushMicrotasks();

      expect(docEvents).toHaveLength(1);
      expect(wireMessages.map((m) => JSON.parse(m))).toEqual([
        { method: 'DOM.documentUpdated', params: {} },
      ]);
      await expect(
        session.send('DOM.getBoxModel', { nodeId: oldBoxId }),
      ).rejects.toThrow('Could not find node with given id');

      const doc2 = await session.send('DOM.getDocument', { depth: -1 });
      const newBox2Node = findCDPNode(
        doc2.root,
        (n) => n.attributes?.includes('v2') === true,
      )!;
      expect(doc2.root.nodeId).toBeGreaterThan(maxOldId);
      expect(newBox2Node.nodeId).toBeGreaterThan(maxOldId);

      // Highlight v2 before direct replacement
      await session.send('Overlay.highlightNode', {
        nodeId: newBox2Node.nodeId,
        highlightConfig: { contentColor: { r: 0, g: 255, b: 0, a: 0.4 } },
      });
      expect(document.querySelector(`[${CDP_OVERLAY_ATTRIBUTE}]`)).not
        .toBeNull();

      // Reload path 2: direct [part="page"] replacement
      const page3 = document.createElement('div');
      page3.setAttribute('part', 'page');
      const box3 = document.createElement('x-view');
      box3.id = 'v3';
      page3.appendChild(box3);
      page2.replaceWith(page3);
      await flushMicrotasks();

      expect(docEvents).toHaveLength(2);
      expect(document.querySelector(`[${CDP_OVERLAY_ATTRIBUTE}]`)).toBeNull();
      await expect(
        session.send('DOM.getBoxModel', { nodeId: newBox2Node.nodeId }),
      ).rejects.toThrow('Could not find node with given id');

      const doc3 = await session.send('DOM.getDocument', { depth: -1 });
      const newBox3Node = findCDPNode(
        doc3.root,
        (n) => n.attributes?.includes('v3') === true,
      )!;
      expect(doc3.root.nodeId).toBeGreaterThan(newBox2Node.nodeId);
      expect(newBox3Node.nodeId).toBeGreaterThan(newBox2Node.nodeId);
    });
  });

  describe('CSS Domain & Decode Worker WASM Pipeline', () => {
    test('CSS.enable, CSS.disable, and CSS.getComputedStyleForNode', async () => {
      const { view, page } = createMountedLynxView();
      const box = document.createElement('x-view');
      box.id = 'styled-box';
      box.setAttribute(
        'style',
        'color: rgb(10, 20, 30); margin-top: 12px; display: flex;',
      );
      page.appendChild(box);

      const session = trackSession(createCDPSession(view));
      await expect(session.send('CSS.enable')).resolves.toEqual({});
      await expect(session.send('CSS.disable')).resolves.toEqual({});

      const { root } = await session.send('DOM.getDocument', { depth: -1 });
      const boxNode = findCDPNode(
        root,
        (n) => n.attributes?.includes('styled-box') === true,
      )!;

      const { computedStyle } = await session.send(
        'CSS.getComputedStyleForNode',
        { nodeId: boxNode.nodeId },
      );
      const map = new Map(computedStyle.map((p) => [p.name, p.value]));
      expect(map.get('color')).toBe('rgb(10, 20, 30)');
      expect(map.get('margin-top')).toBe('12px');
      expect(map.get('display')).toBe('flex');
    });

    test('CSS.createStyleSheet + CSS.setStyleSheetText compiles Lynx CSS through decode.worker + WASM, syncs @font-face, and scopes card vs lazy sheets', async () => {
      const { view, shadowRoot, page } = createMountedLynxView();

      const wrapper = document.createElement('x-view');
      const normalEl = document.createElement('x-view');
      normalEl.className = 'item active';
      wrapper.appendChild(normalEl);

      const lazyEl = document.createElement('x-view');
      lazyEl.className = 'item active lazy-seed';
      lazyEl.setAttribute('l-e-name', 'lazy.js');
      wrapper.appendChild(lazyEl);
      page.appendChild(wrapper);

      const lazyStyle = appendShadowStyle(
        shadowRoot,
        '.lazy-seed[l-e-name="lazy.js"]{color:orange;}',
        { name: 'lazy.js' },
      );

      const session = trackSession(createCDPSession(view));
      await session.send('CSS.enable');

      const { styleSheetId: inspectorId } = await session.send(
        'CSS.createStyleSheet',
        {},
      );
      expect(inspectorId).toMatch(/^inspector-stylesheet-\d+$/);

      const inspectorEl = shadowRoot.querySelector(
        `style[${CDP_INSPECTOR_STYLE_ATTRIBUTE}="inspector"]`,
      ) as HTMLStyleElement | null;
      expect(inspectorEl).not.toBeNull();

      const lynxCss = [
        ':root { --theme: #f00; }',
        '@font-face { font-family: "LynxFont"; src: url("https://example.com/lynx.woff2"); }',
        'view .item.active {',
        '  width: 150rpx;',
        '  display: linear;',
        '  linear-weight: 1;',
        '  flex: 2;',
        '  color: var(--theme);',
        '}',
      ].join('\n');

      await session.send('CSS.setStyleSheetText', {
        styleSheetId: inspectorId,
        text: lynxCss,
      });

      const compiledWebCss = inspectorEl!.textContent ?? '';
      expect(compiledWebCss).toMatch(
        /calc\(\s*150\s*\*\s*var\(--rpx-unit\)\s*\)/,
      );
      expect(compiledWebCss).toContain('--lynx-display:linear');
      expect(compiledWebCss).toContain('display:flex');
      expect(compiledWebCss).toContain('--lynx-linear-weight:1');
      expect(compiledWebCss).toContain('flex:');
      expect(compiledWebCss).toContain('x-view');
      expect(compiledWebCss).toContain('.item.active');
      expect(compiledWebCss).toContain('--theme:#f00');
      expect(compiledWebCss).toContain('var(--theme)');
      // Main-card / unnamed inspector stylesheet scopes selectors with :not([l-e-name])
      expect(compiledWebCss).toContain(':not([l-e-name])');

      // @font-face synced to paired light-DOM <style data-lynx-cdp-fontface="...">
      const fontFaceEl = view.querySelector(
        `style[data-lynx-cdp-fontface="${inspectorId}"]`,
      );
      expect(fontFaceEl).not.toBeNull();
      expect(fontFaceEl!.textContent).toContain('@font-face');
      expect(fontFaceEl!.textContent).toContain('LynxFont');

      const { root } = await session.send('DOM.getDocument', { depth: -1 });
      const normalNode = findCDPNode(
        root,
        (n) =>
          n.localName === 'x-view'
          && n.attributes?.includes('item active') === true
          && n.attributes?.includes('l-e-name') === false,
      )!;
      const lazyNode = findCDPNode(
        root,
        (n) =>
          n.localName === 'x-view'
          && n.attributes?.includes('lazy.js') === true,
      )!;

      // Unnamed inspector sheet matches main-card normalEl, not lazy-bundle lazyEl
      const normalMatched = await session.send('CSS.getMatchedStylesForNode', {
        nodeId: normalNode.nodeId,
      });
      const lazyMatched = await session.send('CSS.getMatchedStylesForNode', {
        nodeId: lazyNode.nodeId,
      });
      const normalInspectorRule = normalMatched.matchedCSSRules?.find(
        (m) => m.rule.styleSheetId === inspectorId,
      );
      expect(normalInspectorRule).toBeDefined();
      expect(normalInspectorRule!.rule.origin).toBe('inspector');
      expect(normalInspectorRule!.rule.selectorList.text).toContain('x-view');
      expect(
        lazyMatched.matchedCSSRules?.some(
          (m) => m.rule.styleSheetId === inspectorId,
        ),
      ).toBe(false);

      // Named <style name="lazy.js"> compiles with [l-e-name="lazy.js"] and matches lazyEl
      const lazySheetId = lazyMatched.matchedCSSRules?.find((m) =>
        m.rule.selectorList.text.includes('.lazy-seed')
      )?.rule.styleSheetId!;
      expect(lazySheetId).toMatch(/^regular-stylesheet-\d+$/);

      await session.send('CSS.setStyleSheetText', {
        styleSheetId: lazySheetId,
        text: 'view .item { padding: 12rpx; }',
      });
      expect(lazyStyle.textContent).toContain('[l-e-name="lazy.js"]');

      const lazyAfter = await session.send('CSS.getMatchedStylesForNode', {
        nodeId: lazyNode.nodeId,
      });
      expect(
        lazyAfter.matchedCSSRules?.some(
          (m) => m.rule.styleSheetId === lazySheetId,
        ),
      ).toBe(true);

      // Removing @font-face removes the paired light-DOM <style>
      await session.send('CSS.setStyleSheetText', {
        styleSheetId: inspectorId,
        text: 'view .item { color: green; }',
      });
      expect(
        view.querySelector(`style[data-lynx-cdp-fontface="${inspectorId}"]`),
      ).toBeNull();

      // Rejects inline:* and unknown styleSheetIds
      await expect(
        session.send('CSS.setStyleSheetText', {
          styleSheetId: 'inline:1',
          text: 'color: red;',
        }),
      ).rejects.toMatchObject({ name: 'CDPProtocolError', code: -32000 });
      await expect(
        session.send('CSS.setStyleSheetText', {
          styleSheetId: 'missing-sheet',
          text: '.a { color: red; }',
        }),
      ).rejects.toMatchObject({ name: 'CDPProtocolError', code: -32000 });
    });

    test('CSS.getMatchedStylesForNode returns only inlineStyle and matchedCSSRules without SourceRange', async () => {
      const { view, shadowRoot, page } = createMountedLynxView();

      appendShadowStyle(
        shadowRoot,
        [
          '.ancestor:not([l-e-name]){font-size:16px;}',
          '.field:not([l-e-name]){color:navy;}',
        ].join('\n'),
      );

      const ancestor = document.createElement('x-view');
      ancestor.className = 'ancestor';
      ancestor.setAttribute('style', 'line-height: 24px;');

      const field = document.createElement('x-input');
      field.className = 'field';
      field.setAttribute('style', 'margin-top: 8px;');
      ancestor.appendChild(field);
      page.appendChild(ancestor);

      const session = trackSession(createCDPSession(view));
      const { styleSheetId: inspectorId } = await session.send(
        'CSS.createStyleSheet',
        {},
      );
      await session.send('CSS.setStyleSheetText', {
        styleSheetId: inspectorId,
        text: [
          '.field {',
          '  width: 240rpx;',
          '  display: linear;',
          '}',
        ].join('\n'),
      });

      const { root } = await session.send('DOM.getDocument', { depth: -1 });
      const fieldNode = findCDPNode(
        root,
        (n) => n.localName === 'x-input',
      )!;

      const matched = await session.send('CSS.getMatchedStylesForNode', {
        nodeId: fieldNode.nodeId,
      });

      // Contract: only inlineStyle and matchedCSSRules are returned (no pseudoElements/inherited/attributesStyle)
      expect(Object.keys(matched).sort()).toEqual([
        'inlineStyle',
        'matchedCSSRules',
      ]);

      // inlineStyle (without range)
      expect(matched.inlineStyle?.styleSheetId).toBe(
        `inline:${fieldNode.backendNodeId}`,
      );
      expect('range' in matched.inlineStyle!).toBe(false);
      expect(matched.inlineStyle?.cssProperties).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'margin-top', value: '8px' }),
        ]),
      );
      for (const prop of matched.inlineStyle!.cssProperties) {
        expect('range' in prop).toBe(false);
      }

      // Compiled CSSOM rule from inspector stylesheet matched via element.matches()
      const inspectorMatch = matched.matchedCSSRules?.find(
        (m) => m.rule.styleSheetId === inspectorId,
      );
      expect(inspectorMatch).toBeDefined();
      expect(inspectorMatch!.matchingSelectors).toEqual([0]);
      expect(inspectorMatch!.rule.selectorList).toEqual({
        selectors: [{ text: inspectorMatch!.rule.selectorList.text }],
        text: inspectorMatch!.rule.selectorList.text,
      });
      expect(inspectorMatch!.rule.selectorList.text).toContain('.field');
      expect('range' in inspectorMatch!.rule.style).toBe(false);
      expect(inspectorMatch!.rule.style.cssText).toMatch(
        /calc\(\s*240\s*\*\s*var\(--rpx-unit\)\s*\)/,
      );
      expect(inspectorMatch!.rule.style.cssProperties).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: 'display',
            value: 'flex',
          }),
        ]),
      );
      for (const prop of inspectorMatch!.rule.style.cssProperties) {
        expect('range' in prop).toBe(false);
      }

      // Regular bundle rule matching .field is included; ancestor-only rule is not
      expect(
        matched.matchedCSSRules?.some(
          (m) =>
            m.rule.origin === 'regular'
            && m.rule.selectorList.text.includes('.field'),
        ),
      ).toBe(true);
      expect(
        matched.matchedCSSRules?.some((m) =>
          m.rule.selectorList.text.includes('.ancestor')
        ),
      ).toBe(false);
    });

    test('CSS.setStyleTexts transforms Lynx CSS for inlineStyle and stylesheet rules without double-scoping, and validates transactionally', async () => {
      const { view, shadowRoot, page } = createMountedLynxView();

      const bundleStyle = appendShadowStyle(
        shadowRoot,
        '.untouched:not([l-e-name]){color:red;}\n.editable:not([l-e-name]){width:10px;}',
      );

      const box = document.createElement('x-view');
      box.className = 'editable';
      page.appendChild(box);

      const session = trackSession(createCDPSession(view));
      const { root } = await session.send('DOM.getDocument', { depth: -1 });
      const boxNode = findCDPNode(root, (n) => n.localName === 'x-view')!;

      // 1. Edit inlineStyle with Lynx CSS
      const inlineSheetId = `inline:${boxNode.backendNodeId}`;
      const editInline1 = await session.send('CSS.setStyleTexts', {
        edits: [
          {
            styleSheetId: inlineSheetId,
            range: { startLine: 0, startColumn: 0, endLine: 0, endColumn: 0 },
            text: 'width: 200rpx; display: linear;',
          },
        ],
      });
      expect(editInline1.styles).toHaveLength(1);
      const domStyleAfter1 = box.getAttribute('style') ?? '';
      expect(domStyleAfter1).toMatch(
        /calc\(\s*200\s*\*\s*var\(--rpx-unit\)\s*\)/,
      );
      expect(domStyleAfter1).toContain('--lynx-display:linear');
      expect(domStyleAfter1).toContain('display:flex');

      // Splice inlineStyle using SourceRange computed from element's style attribute
      const widthDeclMatch = /width\s*:[^;]+;?/.exec(domStyleAfter1);
      expect(widthDeclMatch).not.toBeNull();
      const inlineWidthRange = findRangeInText(
        domStyleAfter1,
        widthDeclMatch![0],
      );

      await session.send('CSS.setStyleTexts', {
        edits: [
          {
            styleSheetId: inlineSheetId,
            range: inlineWidthRange,
            text: 'width: 300rpx;',
          },
        ],
      });
      expect(box.getAttribute('style')).toMatch(
        /calc\(\s*300\s*\*\s*var\(--rpx-unit\)\s*\)/,
      );
      expect(box.getAttribute('style')).toContain('--lynx-display:linear');

      // 2. Edit a rule in an inspector stylesheet using SourceRange computed from <style>.textContent
      const { styleSheetId: inspectorId } = await session.send(
        'CSS.createStyleSheet',
        {},
      );
      await session.send('CSS.setStyleSheetText', {
        styleSheetId: inspectorId,
        text: '.editable { height: 80rpx; }',
      });
      const inspectorStyleEl = shadowRoot.querySelector(
        `style[${CDP_INSPECTOR_STYLE_ATTRIBUTE}="inspector"]`,
      )!;
      const inspectorCss = inspectorStyleEl.textContent ?? '';
      const inspectorBodyRange = findRangeInText(
        inspectorCss,
        inspectorCss.slice(
          inspectorCss.indexOf('{') + 1,
          inspectorCss.lastIndexOf('}'),
        ),
      );

      const editInspector = await session.send('CSS.setStyleTexts', {
        edits: [
          {
            styleSheetId: inspectorId,
            range: inspectorBodyRange,
            text: 'height: 160rpx;',
          },
        ],
      });
      expect(editInspector.styles[0]!.cssText).toMatch(
        /calc\(\s*160\s*\*\s*var\(--rpx-unit\)\s*\)/,
      );
      expect(inspectorStyleEl.textContent).toMatch(
        /calc\(\s*160\s*\*\s*var\(--rpx-unit\)\s*\)/,
      );

      // 3. Edit a rule in a pre-existing bundle <style> element without double-scoping untouched rules
      const matchedForBundle = await session.send(
        'CSS.getMatchedStylesForNode',
        { nodeId: boxNode.nodeId },
      );
      const bundleRuleMatch = matchedForBundle.matchedCSSRules!.find(
        (m) =>
          m.rule.origin === 'regular'
          && m.rule.selectorList.text.includes('.editable:not([l-e-name])'),
      )!;
      const bundleSheetId = bundleRuleMatch.rule.styleSheetId!;
      const bundleRange = findRangeInText(
        bundleStyle.textContent ?? '',
        'width:10px;',
      );

      await session.send('CSS.setStyleTexts', {
        edits: [
          {
            styleSheetId: bundleSheetId,
            range: bundleRange,
            text: 'width: 120rpx; display: linear;',
          },
        ],
      });

      const updatedBundleCss = bundleStyle.textContent ?? '';
      expect(updatedBundleCss).toMatch(
        /calc\(\s*120\s*\*\s*var\(--rpx-unit\)\s*\)/,
      );
      expect(updatedBundleCss).toContain('--lynx-display:linear');
      expect(updatedBundleCss).toContain('display:flex');
      expect(updatedBundleCss).toContain('.untouched:not([l-e-name])');
      expect(updatedBundleCss).not.toContain(
        ':not([l-e-name]):not([l-e-name])',
      );

      // 4. Transactional validation: invalid second edit leaves earlier edits unapplied
      const styleBeforeRollback = box.getAttribute('style');
      const inspectorBeforeRollback = inspectorStyleEl.textContent;

      await expect(
        session.send('CSS.setStyleTexts', {
          edits: [
            {
              styleSheetId: inlineSheetId,
              range: { startLine: 0, startColumn: 0, endLine: 0, endColumn: 0 },
              text: 'opacity: 0.5; ',
            },
            {
              styleSheetId: inspectorId,
              range: {
                startLine: 99,
                startColumn: 0,
                endLine: 99,
                endColumn: 5,
              },
              text: 'color: black;',
            },
          ],
        }),
      ).rejects.toMatchObject({ name: 'CDPProtocolError', code: -32602 });

      expect(box.getAttribute('style')).toBe(styleBeforeRollback);
      expect(inspectorStyleEl.textContent).toBe(inspectorBeforeRollback);

      await expect(
        session.send('CSS.setStyleTexts', {
          edits: [
            {
              styleSheetId: inlineSheetId,
              range: { startLine: 0, startColumn: 0, endLine: 0, endColumn: 0 },
              text: 'opacity: 0.2; ',
            },
            {
              styleSheetId: 'non-existent-sheet',
              range: { startLine: 0, startColumn: 0, endLine: 0, endColumn: 0 },
              text: 'color: red;',
            },
          ],
        }),
      ).rejects.toMatchObject({ name: 'CDPProtocolError', code: -32000 });
      expect(box.getAttribute('style')).toBe(styleBeforeRollback);
    });
  });

  describe('Overlay Domain', () => {
    test('Overlay.highlightNode renders SVG box model layers & tooltip synchronously, tracks scroll/lynxscroll/resize/DOM mutations, and clears on hideHighlight / disable', async () => {
      const { view, page } = createMountedLynxView();

      const scrollView = document.createElement('x-scroll-view');
      const scrollShadow = scrollView.shadowRoot
        ?? scrollView.attachShadow({ mode: 'open' });
      if (!scrollShadow.querySelector('slot')) {
        scrollShadow.appendChild(document.createElement('slot'));
      }

      const box = document.createElement('x-view');
      box.id = 'hero';
      box.className = 'card active';
      box.style.margin = '4px';
      box.style.borderStyle = 'solid';
      box.style.borderWidth = '2px';
      box.style.padding = '6px';

      let currentRect: RectInput = {
        left: 50,
        top: 60,
        width: 120,
        height: 80,
      };
      Object.defineProperty(box, 'getBoundingClientRect', {
        configurable: true,
        value: () => makeDOMRect(currentRect),
      });

      scrollView.appendChild(box);
      page.appendChild(scrollView);

      const session = trackSession(createCDPSession(view));
      await expect(session.send('Overlay.enable')).resolves.toEqual({});

      const { root } = await session.send('DOM.getDocument', { depth: -1 });
      const boxNode = findCDPNode(
        root,
        (n) => n.attributes?.includes('hero') === true,
      )!;

      await session.send('Overlay.highlightNode', {
        nodeId: boxNode.nodeId,
        highlightConfig: {
          showInfo: true,
          contentColor: { r: 111, g: 168, b: 220, a: 0.66 },
          paddingColor: { r: 147, g: 196, b: 125, a: 0.55 },
          borderColor: { r: 255, g: 229, b: 153, a: 0.66 },
          marginColor: { r: 246, g: 178, b: 107, a: 0.66 },
        },
      });

      const overlayContainer = document.querySelector(
        `[${CDP_OVERLAY_ATTRIBUTE}="true"]`,
      );
      expect(overlayContainer).not.toBeNull();
      const svg = overlayContainer!.querySelector('svg')!;
      expect(svg).not.toBeNull();

      expect(
        svg
          .querySelector('path[data-lynx-cdp-layer="margin"]')
          ?.getAttribute('fill'),
      ).toBe('rgba(246, 178, 107, 0.66)');
      expect(
        svg
          .querySelector('path[data-lynx-cdp-layer="border"]')
          ?.getAttribute('fill'),
      ).toBe('rgba(255, 229, 153, 0.66)');
      expect(
        svg
          .querySelector('path[data-lynx-cdp-layer="padding"]')
          ?.getAttribute('fill'),
      ).toBe('rgba(147, 196, 125, 0.55)');
      const contentPath = svg.querySelector(
        'path[data-lynx-cdp-layer="content"]',
      );
      expect(contentPath?.getAttribute('fill')).toBe(
        'rgba(111, 168, 220, 0.66)',
      );
      expect(contentPath?.getAttribute('d')).toBe(
        'M 58 68 L 162 68 L 162 132 L 58 132 Z',
      );

      const tooltip = svg.querySelector('[data-lynx-cdp-tooltip="true"]');
      expect(tooltip).not.toBeNull();
      expect(tooltip!.textContent).toContain('x-view#hero.card.active');
      expect(tooltip!.textContent).toContain('120 × 80');

      // 1. Dynamic update on scroll inside ancestor <x-scroll-view>'s shadowRoot
      currentRect = { left: 50, top: 20, width: 120, height: 80 };
      scrollShadow.dispatchEvent(new Event('scroll'));
      await waitNextFrame();
      expect(
        svg
          .querySelector('path[data-lynx-cdp-layer="content"]')
          ?.getAttribute('d'),
      ).toBe('M 58 28 L 162 28 L 162 92 L 58 92 Z');

      // 2. Dynamic update on lynxscroll inside shadowRoot
      currentRect = { left: 70, top: 30, width: 120, height: 80 };
      scrollShadow.dispatchEvent(new Event('lynxscroll'));
      await waitNextFrame();
      expect(
        svg
          .querySelector('path[data-lynx-cdp-layer="content"]')
          ?.getAttribute('d'),
      ).toBe('M 78 38 L 182 38 L 182 102 L 78 102 Z');

      // 3. Dynamic update on window resize
      currentRect = { left: 80, top: 40, width: 140, height: 90 };
      window.dispatchEvent(new Event('resize'));
      await waitNextFrame();
      expect(
        svg
          .querySelector('path[data-lynx-cdp-layer="content"]')
          ?.getAttribute('d'),
      ).toBe('M 88 48 L 212 48 L 212 122 L 88 122 Z');
      expect(
        svg.querySelector('[data-lynx-cdp-tooltip="true"]')?.textContent,
      ).toContain('140 × 90');

      // 4. Dynamic update on DOM mutation
      currentRect = { left: 100, top: 50, width: 140, height: 90 };
      box.setAttribute('data-moved', 'true');
      await flushMicrotasks();
      await waitNextFrame();
      expect(
        svg
          .querySelector('path[data-lynx-cdp-layer="content"]')
          ?.getAttribute('d'),
      ).toBe('M 108 58 L 232 58 L 232 132 L 108 132 Z');

      // hideHighlight removes overlay cleanly
      await expect(session.send('Overlay.hideHighlight')).resolves.toEqual({});
      expect(
        document.querySelector(`[${CDP_OVERLAY_ATTRIBUTE}="true"]`),
      ).toBeNull();

      // Highlight by backendNodeId & selector, then disable removes overlay cleanly
      await session.send('Overlay.highlightNode', {
        backendNodeId: boxNode.backendNodeId,
        highlightConfig: { contentColor: { r: 10, g: 20, b: 30, a: 0.5 } },
      });
      expect(
        document.querySelector(`[${CDP_OVERLAY_ATTRIBUTE}="true"]`),
      ).not.toBeNull();
      await session.send('Overlay.highlightNode', {
        selector: '#hero',
        highlightConfig: { contentColor: { r: 20, g: 30, b: 40, a: 0.5 } },
      });
      expect(
        document
          .querySelector(
            `[${CDP_OVERLAY_ATTRIBUTE}="true"] path[data-lynx-cdp-layer="content"]`,
          )
          ?.getAttribute('fill'),
      ).toBe('rgba(20, 30, 40, 0.5)');

      await expect(session.send('Overlay.disable')).resolves.toEqual({});
      expect(
        document.querySelector(`[${CDP_OVERLAY_ATTRIBUTE}="true"]`),
      ).toBeNull();
    });
  });

  describe('Page Domain', () => {
    interface MockTrack {
      readyState: 'live' | 'ended';
      stop: ReturnType<typeof rstest.fn>;
      addEventListener: (type: string, cb: () => void) => void;
      removeEventListener: (type: string, cb: () => void) => void;
      triggerEnded: () => void;
    }

    function createMockStream(): { stream: MediaStream; track: MockTrack } {
      const listeners = new Set<() => void>();
      const track: MockTrack = {
        readyState: 'live',
        stop: rstest.fn(() => {
          track.readyState = 'ended';
        }),
        addEventListener(type: string, cb: () => void) {
          if (type === 'ended') listeners.add(cb);
        },
        removeEventListener(type: string, cb: () => void) {
          if (type === 'ended') listeners.delete(cb);
        },
        triggerEnded() {
          track.readyState = 'ended';
          for (const cb of Array.from(listeners)) cb();
        },
      };
      const stream = {
        getTracks: () => [track],
        getVideoTracks: () => [track],
      } as unknown as MediaStream;
      return { stream, track };
    }

    let originalMediaDevices: PropertyDescriptor | undefined;
    let originalInnerWidth: PropertyDescriptor | undefined;
    let originalInnerHeight: PropertyDescriptor | undefined;
    let originalDpr: PropertyDescriptor | undefined;

    beforeEach(() => {
      originalMediaDevices = Object.getOwnPropertyDescriptor(
        globalThis.navigator,
        'mediaDevices',
      );
      originalInnerWidth = Object.getOwnPropertyDescriptor(
        window,
        'innerWidth',
      );
      originalInnerHeight = Object.getOwnPropertyDescriptor(
        window,
        'innerHeight',
      );
      originalDpr = Object.getOwnPropertyDescriptor(
        window,
        'devicePixelRatio',
      );
    });

    afterEach(() => {
      if (originalMediaDevices) {
        Object.defineProperty(
          globalThis.navigator,
          'mediaDevices',
          originalMediaDevices,
        );
      } else {
        delete (globalThis.navigator as unknown as Record<string, unknown>)
          .mediaDevices;
      }
      if (originalInnerWidth) {
        Object.defineProperty(window, 'innerWidth', originalInnerWidth);
      }
      if (originalInnerHeight) {
        Object.defineProperty(window, 'innerHeight', originalInnerHeight);
      }
      if (originalDpr) {
        Object.defineProperty(window, 'devicePixelRatio', originalDpr);
      }
    });

    function setupCaptureMocks(opts?: {
      videoWidth?: number;
      videoHeight?: number;
      viewportWidth?: number;
      viewportHeight?: number;
      devicePixelRatio?: number;
      onDrawImage?: (...args: unknown[]) => void;
    }) {
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        value: opts?.viewportWidth ?? 800,
      });
      Object.defineProperty(window, 'innerHeight', {
        configurable: true,
        value: opts?.viewportHeight ?? 600,
      });
      Object.defineProperty(window, 'devicePixelRatio', {
        configurable: true,
        value: opts?.devicePixelRatio ?? 2,
      });

      const createdStreams: Array<{ stream: MediaStream; track: MockTrack }> =
        [];
      const getDisplayMedia = rstest.fn(async () => {
        const entry = createMockStream();
        createdStreams.push(entry);
        return entry.stream;
      });
      Object.defineProperty(globalThis.navigator, 'mediaDevices', {
        configurable: true,
        value: { getDisplayMedia },
      });

      rstest
        .spyOn(window.HTMLMediaElement.prototype, 'readyState', 'get')
        .mockReturnValue(4);
      rstest
        .spyOn(window.HTMLVideoElement.prototype, 'videoWidth', 'get')
        .mockReturnValue(opts?.videoWidth ?? 1600);
      rstest
        .spyOn(window.HTMLVideoElement.prototype, 'videoHeight', 'get')
        .mockReturnValue(opts?.videoHeight ?? 1200);
      rstest
        .spyOn(window.HTMLMediaElement.prototype, 'play')
        .mockResolvedValue(undefined);
      rstest
        .spyOn(window.HTMLMediaElement.prototype, 'pause')
        .mockImplementation(() => {});

      const drawImage = rstest.fn((...args: unknown[]) => {
        opts?.onDrawImage?.(...args);
      });
      const toDataURL = rstest.fn((mimeType?: string, quality?: number) => {
        const encoded = Buffer.from(
          `${mimeType ?? 'image/png'}:${quality ?? 'default'}`,
        ).toString('base64');
        return `data:${mimeType ?? 'image/png'};base64,${encoded}`;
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
        createdStreams,
        drawImage,
        toDataURL,
        canvases,
      };
    }

    test('Page.enable, Page.disable, format/quality encoding, clip scaling, overlay hiding, stream caching, track restart, and cleanup', async () => {
      const { view, page } = createMountedLynxView();
      const box = document.createElement('x-view');
      stubRect(box, { left: 10, top: 10, width: 100, height: 50 });
      page.appendChild(box);

      const overlayVisibilityDuringDraw: string[] = [];
      const mocks = setupCaptureMocks({
        onDrawImage: () => {
          const overlay = document.querySelector(
            `[${CDP_OVERLAY_ATTRIBUTE}="true"]`,
          ) as HTMLElement | null;
          overlayVisibilityDuringDraw.push(
            overlay ? overlay.style.getPropertyValue('visibility') : 'none',
          );
        },
      });

      const session = trackSession(createCDPSession(view));
      await expect(session.send('Page.enable')).resolves.toEqual({});

      const { root } = await session.send('DOM.getDocument', { depth: -1 });
      const boxNode = findCDPNode(root, (n) => n.localName === 'x-view')!;
      await session.send('Overlay.highlightNode', {
        nodeId: boxNode.nodeId,
        highlightConfig: { contentColor: { r: 0, g: 128, b: 255, a: 0.4 } },
      });
      const overlayEl = document.querySelector(
        `[${CDP_OVERLAY_ATTRIBUTE}="true"]`,
      ) as HTMLElement;
      expect(overlayEl.style.getPropertyValue('visibility')).toBe('');

      // 1. Default png
      const pngResult = await session.send('Page.captureScreenshot');
      expect(mocks.getDisplayMedia).toHaveBeenCalledTimes(1);
      expect(mocks.toDataURL).toHaveBeenLastCalledWith('image/png', undefined);
      expect(Buffer.from(pngResult.data, 'base64').toString('utf8')).toBe(
        'image/png:default',
      );
      expect(overlayVisibilityDuringDraw[0]).toBe('hidden');
      expect(overlayEl.style.getPropertyValue('visibility')).toBe('');

      // 2. jpeg quality: 80 (reuses cached live stream)
      const jpegResult = await session.send('Page.captureScreenshot', {
        format: 'jpeg',
        quality: 80,
      });
      expect(mocks.getDisplayMedia).toHaveBeenCalledTimes(1);
      expect(mocks.toDataURL).toHaveBeenLastCalledWith('image/jpeg', 0.8);
      expect(Buffer.from(jpegResult.data, 'base64').toString('utf8')).toBe(
        'image/jpeg:0.8',
      );

      // 3. webp quality: 50 + clip scaling
      const webpResult = await session.send('Page.captureScreenshot', {
        format: 'webp',
        quality: 50,
        clip: { x: 10, y: 20, width: 100, height: 50, scale: 1.5 },
      });
      expect(mocks.getDisplayMedia).toHaveBeenCalledTimes(1);
      expect(mocks.toDataURL).toHaveBeenLastCalledWith('image/webp', 0.5);
      expect(Buffer.from(webpResult.data, 'base64').toString('utf8')).toBe(
        'image/webp:0.5',
      );
      const lastCanvas = mocks.canvases[mocks.canvases.length - 1]!;
      expect(lastCanvas.width).toBe(300);
      expect(lastCanvas.height).toBe(150);
      expect(mocks.drawImage).toHaveBeenLastCalledWith(
        expect.anything(),
        20,
        40,
        200,
        100,
        0,
        0,
        300,
        150,
      );

      // 4. Ending live track (readyState or 'ended' event) forces re-request
      mocks.createdStreams[0]!.track.readyState = 'ended';
      await session.send('Page.captureScreenshot');
      expect(mocks.getDisplayMedia).toHaveBeenCalledTimes(2);
      expect(mocks.createdStreams[0]!.track.stop).toHaveBeenCalledTimes(1);

      mocks.createdStreams[1]!.track.triggerEnded();
      expect(mocks.createdStreams[1]!.track.stop).toHaveBeenCalledTimes(1);
      await session.send('Page.captureScreenshot');
      expect(mocks.getDisplayMedia).toHaveBeenCalledTimes(3);

      // 5. Page.disable stops active tracks
      await expect(session.send('Page.disable')).resolves.toEqual({});
      expect(mocks.createdStreams[2]!.track.stop).toHaveBeenCalledTimes(1);

      // 6. session.dispose() stops active tracks
      await session.send('Page.captureScreenshot');
      expect(mocks.getDisplayMedia).toHaveBeenCalledTimes(4);
      session.dispose();
      expect(mocks.createdStreams[3]!.track.stop).toHaveBeenCalledTimes(1);
    });

    test('Page.captureScreenshot rejects invalid format, quality, clip, and missing/denied getDisplayMedia', async () => {
      const { view } = createMountedLynxView();
      const session = trackSession(createCDPSession(view));

      await expect(
        session.send('Page.captureScreenshot', {
          format: 'gif' as unknown as 'png',
        }),
      ).rejects.toMatchObject({ name: 'CDPProtocolError', code: -32602 });

      await expect(
        session.send('Page.captureScreenshot', {
          format: 'jpeg',
          quality: 150,
        }),
      ).rejects.toMatchObject({ name: 'CDPProtocolError', code: -32602 });
      await expect(
        session.send('Page.captureScreenshot', { format: 'jpeg', quality: -5 }),
      ).rejects.toMatchObject({ name: 'CDPProtocolError', code: -32602 });

      await expect(
        session.send('Page.captureScreenshot', {
          clip: { x: 0, y: 0, width: 0, height: 100, scale: 1 },
        }),
      ).rejects.toMatchObject({ name: 'CDPProtocolError', code: -32602 });
      await expect(
        session.send('Page.captureScreenshot', {
          clip: { x: 0, y: 0, width: 100, height: 100, scale: 0 },
        }),
      ).rejects.toMatchObject({ name: 'CDPProtocolError', code: -32602 });

      Object.defineProperty(globalThis.navigator, 'mediaDevices', {
        configurable: true,
        value: undefined,
      });
      await expect(
        session.send('Page.captureScreenshot'),
      ).rejects.toBeInstanceOf(CDPProtocolError);
      await expect(
        session.send('Page.captureScreenshot'),
      ).rejects.toMatchObject({ code: -32000 });

      Object.defineProperty(globalThis.navigator, 'mediaDevices', {
        configurable: true,
        value: {
          getDisplayMedia: rstest.fn(async () => {
            throw new Error('Permission denied');
          }),
        },
      });
      await expect(
        session.send('Page.captureScreenshot'),
      ).rejects.toMatchObject({
        name: 'CDPProtocolError',
        code: -32000,
        message: expect.stringContaining('Permission denied'),
      });
    });
  });
});
