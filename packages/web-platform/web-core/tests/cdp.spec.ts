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

// Ensure DOM globals expected by @lynx-js/web-elements custom elements exist in JSDOM.
if (typeof globalThis.Node === 'undefined') {
  Object.defineProperty(globalThis, 'Node', {
    configurable: true,
    writable: true,
    value: window.Node,
  });
}

import {
  CDP_INSPECTOR_STYLE_ATTRIBUTE,
  CDP_OVERLAY_ATTRIBUTE,
  CDPProtocolError,
  createCDPSession,
  getCDPSession,
  LynxCDPSession,
} from '../ts/cdp/index.js';
import type { CDPNode, CDPResponseMessage } from '../ts/cdp/index.js';
import '../ts/client/mainthread/LynxView.js';
import { LynxViewElement } from '../ts/client/mainthread/LynxView.js';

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

function createMountedLynxView(): {
  view: LynxViewElement;
  shadowRoot: ShadowRoot;
  page: HTMLDivElement;
} {
  const view = document.createElement('lynx-view') as LynxViewElement;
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

  const style = document.createElement('style');
  style.textContent = '.initial-bundle-rule:not([l-e-name]){color:green;}';
  shadowRoot.appendChild(style);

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
  if (node.children) {
    for (const child of node.children) {
      const found = findCDPNode(child, predicate);
      if (found) {
        return found;
      }
    }
  }
  if (node.shadowRoots) {
    for (const sr of node.shadowRoots) {
      const found = findCDPNode(sr, predicate);
      if (found) {
        return found;
      }
    }
  }
  return undefined;
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

async function waitNextFrame(): Promise<void> {
  await new Promise<void>((resolve) => {
    globalThis.requestAnimationFrame(() => {
      setTimeout(resolve, 0);
    });
  });
}

describe('@lynx-js/web-core/cdp', () => {
  const sessionsToDispose: LynxCDPSession[] = [];

  function trackSession(session: LynxCDPSession): LynxCDPSession {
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
        'CDP session has been disposed',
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

      // String JSON request
      const strResp = await session.handleMessage(
        JSON.stringify({ id: 1, method: 'DOM.enable', sessionId: 's-1' }),
      );
      expect(typeof strResp).toBe('string');
      expect(JSON.parse(strResp)).toEqual({
        id: 1,
        result: {},
        sessionId: 's-1',
      });

      // Object request via dispatchMessage alias
      const objResp: CDPResponseMessage = await session.dispatchMessage({
        id: 2,
        method: 'DOM.getDocument',
        params: { depth: 0 },
      });
      expect(objResp.id).toBe(2);
      expect(objResp.error).toBeUndefined();
      expect((objResp.result as { root: CDPNode }).root.nodeType).toBe(9);

      // Invalid JSON (-32700)
      const parseErrRaw = await session.handleMessage('{not valid json');
      expect(JSON.parse(parseErrRaw)).toEqual({
        id: 0,
        error: {
          code: -32700,
          message: 'Parse error',
        },
      });

      // Invalid request (-32600)
      const invalidReqObj = await session.handleMessage(
        { id: 3 } as unknown as { id: number; method: string },
      );
      expect(invalidReqObj).toEqual({
        id: 3,
        error: {
          code: -32600,
          message: 'Invalid Request',
        },
      });

      const invalidReqStr = await session.handleMessage(
        JSON.stringify({ id: 4, params: {} }),
      );
      expect(JSON.parse(invalidReqStr)).toEqual({
        id: 4,
        error: {
          code: -32600,
          message: 'Invalid Request',
        },
      });

      // Unknown method (-32601)
      const unknownResp = await session.handleMessage({
        id: 5,
        method: 'Runtime.evaluate',
      });
      expect(unknownResp).toEqual({
        id: 5,
        error: {
          code: -32601,
          message: '\'Runtime.evaluate\' wasn\'t found',
        },
      });

      // All 6 responses should have been streamed to onMessage listener
      expect(receivedRaw).toHaveLength(6);
      unsubscribe();

      await session.handleMessage({ id: 6, method: 'CSS.enable' });
      expect(receivedRaw).toHaveLength(6);
    });
  });

  describe('DOM Domain', () => {
    test('DOM.getDocument filters shadow plumbing, honors depth, attributes, pierce, and slot distributedNodes', async () => {
      const { view, shadowRoot, page } = createMountedLynxView();

      // Add extra overlay and inspector stylesheet inside shadowRoot to verify filtering
      const overlayEl = document.createElement('div');
      overlayEl.setAttribute(CDP_OVERLAY_ATTRIBUTE, 'true');
      shadowRoot.appendChild(overlayEl);

      const inspectorStyle = document.createElement('style');
      inspectorStyle.setAttribute(CDP_INSPECTOR_STYLE_ATTRIBUTE, 'inspector');
      shadowRoot.appendChild(inspectorStyle);

      // Build Lynx DOM tree: <x-view> -> <x-text> -> <raw-text> + slotted custom component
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

      // Default depth = 1: returns [part="page"] with childNodeCount and no children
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

      // depth: 0 omits root.children
      const depth0 = await session.send('DOM.getDocument', { depth: 0 });
      expect(depth0.root.childNodeCount).toBe(1);
      expect(depth0.root.children).toBeUndefined();

      // depth: 2 includes page -> container, but not container's children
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

      // Invalid depth: -2 throws -32602
      await expect(
        session.send('DOM.getDocument', { depth: -2 }),
      ).rejects.toMatchObject({
        name: 'CDPProtocolError',
        code: -32602,
      });

      // depth: -1 with pierce: false omits shadowRoots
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

      // Verify <raw-text> text node is present
      const rawTextNode = findCDPNode(
        unpierced.root,
        (n) => n.localName === 'raw-text',
      );
      expect(rawTextNode?.children?.[0]?.nodeType).toBe(3);
      expect(rawTextNode?.children?.[0]?.nodeValue).toBe('Hello Lynx');

      // depth: -1 with pierce: true traverses component shadowRoot and slot distributedNodes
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
      expect(slotNode).toBeDefined();
      const slottedChildNode = findCDPNode(
        piercedHost!,
        (n) =>
          n.localName === 'x-view'
          && n.attributes?.includes('slotted-item') === true,
      );
      expect(slottedChildNode).toBeDefined();
      expect(slotNode!.distributedNodes).toEqual([
        {
          nodeType: 1,
          nodeName: 'X-VIEW',
          backendNodeId: slottedChildNode!.backendNodeId,
        },
      ]);
    });

    test('DOM.getNodeForLocation handles hit-testing, shadow DOM piercing, pointer-events: none, overlay exclusion, and out-of-bounds', async () => {
      const { view, shadowRoot, page } = createMountedLynxView();
      stubRect(page, { left: 0, top: 0, width: 400, height: 400 });

      const target = document.createElement('x-view');
      target.id = 'target-box';
      stubRect(target, { left: 20, top: 20, width: 100, height: 100 });
      page.appendChild(target);

      const pointerNone = document.createElement('x-view');
      pointerNone.id = 'glass-overlay';
      pointerNone.style.pointerEvents = 'none';
      stubRect(pointerNone, { left: 20, top: 20, width: 100, height: 100 });
      page.appendChild(pointerNone);

      const compHost = document.createElement('x-custom-input');
      compHost.id = 'input-host';
      stubRect(compHost, { left: 150, top: 20, width: 120, height: 40 });
      const compShadow = compHost.attachShadow({ mode: 'open' });
      const innerInput = document.createElement('input');
      innerInput.id = 'inner-input';
      stubRect(innerInput, { left: 155, top: 25, width: 110, height: 30 });
      compShadow.appendChild(innerInput);
      page.appendChild(compHost);

      // Mount a CDP overlay directly on top of everything
      const cdpOverlay = document.createElement('div');
      cdpOverlay.setAttribute(CDP_OVERLAY_ATTRIBUTE, 'true');
      stubRect(cdpOverlay, { left: 0, top: 0, width: 400, height: 400 });
      shadowRoot.appendChild(cdpOverlay);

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

      // 1. Geometric fallback (JSDOM default when elementsFromPoint is absent)
      // ignorePointerEventsNone: false skips pointer-events: none and hits target-box
      const hitNormal = await session.send('DOM.getNodeForLocation', {
        x: 50,
        y: 50,
        ignorePointerEventsNone: false,
      });
      expect(hitNormal.nodeId).toBe(targetNode.nodeId);
      expect(hitNormal.backendNodeId).toBe(targetNode.backendNodeId);
      expect(hitNormal.frameId).toMatch(/^lynx-frame-\d+$/);

      // ignorePointerEventsNone: true hits pointer-events: none element painted on top
      const hitPointerNone = await session.send('DOM.getNodeForLocation', {
        x: 50,
        y: 50,
        ignorePointerEventsNone: true,
      });
      expect(hitPointerNone.nodeId).toBe(pointerNoneNode.nodeId);

      // includeUserAgentShadowDOM: false stops at component host
      const hitHost = await session.send('DOM.getNodeForLocation', {
        x: 180,
        y: 35,
        includeUserAgentShadowDOM: false,
      });
      expect(hitHost.nodeId).toBe(hostNode.nodeId);

      // includeUserAgentShadowDOM: true drills into component shadowRoot
      const hitInner = await session.send('DOM.getNodeForLocation', {
        x: 180,
        y: 35,
        includeUserAgentShadowDOM: true,
      });
      expect(hitInner.nodeId).toBe(innerInputNode.nodeId);

      // Outside <lynx-view> bounds throws -32000
      await expect(
        session.send('DOM.getNodeForLocation', { x: 999, y: 999 }),
      ).rejects.toMatchObject({
        name: 'CDPProtocolError',
        code: -32000,
      });

      // Invalid coordinates throw -32602
      await expect(
        session.send('DOM.getNodeForLocation', { x: Number.NaN, y: 10 }),
      ).rejects.toMatchObject({
        name: 'CDPProtocolError',
        code: -32602,
      });

      // 2. Native elementsFromPoint path (verifies CDP overlay is skipped and
      //    ignorePointerEventsNone still finds pointer-events: none elements)
      Object.defineProperty(shadowRoot, 'elementsFromPoint', {
        configurable: true,
        value: (x: number, y: number) => {
          if (x >= 20 && x <= 120 && y >= 20 && y <= 120) {
            return [cdpOverlay, target, page];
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

      const nativeNormal = await session.send('DOM.getNodeForLocation', {
        x: 50,
        y: 50,
      });
      expect(nativeNormal.nodeId).toBe(targetNode.nodeId);

      const nativePointerNone = await session.send('DOM.getNodeForLocation', {
        x: 50,
        y: 50,
        ignorePointerEventsNone: true,
      });
      expect(nativePointerNone.nodeId).toBe(pointerNoneNode.nodeId);

      const nativeInner = await session.send('DOM.getNodeForLocation', {
        x: 180,
        y: 35,
        includeUserAgentShadowDOM: true,
      });
      expect(nativeInner.nodeId).toBe(innerInputNode.nodeId);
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
      const textNode = document.createTextNode('Text range');
      contentsBox.appendChild(textNode);
      page.appendChild(contentsBox);

      // Stub Range.getBoundingClientRect (not implemented in JSDOM)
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
      // border: [100, 50, 300.4, 50, 300.4, 150.6, 100, 150.6]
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
      // padding: inset by border (top: 2, right: 3, bottom: 4, left: 5)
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
      // content: inset by padding (top: 6, right: 7, bottom: 8, left: 9)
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
      // margin: outset by margin (top: 10, right: 12, bottom: 14, left: 16)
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

      // Rejects display: none
      await expect(
        session.send('DOM.getBoxModel', { nodeId: hiddenNode.nodeId }),
      ).rejects.toMatchObject({
        name: 'CDPProtocolError',
        code: -32000,
      });

      // Rejects #document
      await expect(
        session.send('DOM.getBoxModel', { nodeId: root.nodeId }),
      ).rejects.toMatchObject({
        name: 'CDPProtocolError',
        code: -32000,
      });

      // Handles display: contents via Range.getBoundingClientRect()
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

      // Handles Text node via Range.getBoundingClientRect()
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

      // Highlight cleared
      expect(document.querySelector(`[${CDP_OVERLAY_ATTRIBUTE}]`)).toBeNull();

      // Cached nodeId invalidated
      await expect(
        session.send('DOM.getBoxModel', { nodeId: boxNode.nodeId }),
      ).rejects.toThrow('Could not find node with given id');

      // Reload while disabled does not emit DOM.documentUpdated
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

      // Reload path 2: direct [part="page"] replacement without innerHTML wipe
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

  describe('CSS Domain & LynxXML WASM Compilation', () => {
    test('CSS.enable, CSS.disable, and CSS.getComputedStyleForNode (including custom properties)', async () => {
      const { view, page } = createMountedLynxView();
      const box = document.createElement('x-view');
      box.id = 'styled-box';
      box.setAttribute(
        'style',
        'color: rgb(10, 20, 30); --brand-accent: #ff5500; --gap: 12px;',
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
      expect(map.get('--brand-accent')).toBe('#ff5500');
      expect(map.get('--gap')).toBe('12px');
    });

    test('CSS.createStyleSheet + CSS.setStyleSheetText compiles Lynx CSS via WASM pipeline, syncs @font-face, and scopes inspector vs regular sheets', async () => {
      const { view, shadowRoot, page } = createMountedLynxView();

      const normalEl = document.createElement('x-view');
      normalEl.className = 'item';
      normalEl.setAttribute('data-active', '1');
      page.appendChild(normalEl);

      const lazyEl = document.createElement('x-view');
      lazyEl.className = 'item';
      lazyEl.setAttribute('l-e-name', 'lazy.js');
      lazyEl.setAttribute('data-active', '1');
      page.appendChild(lazyEl);

      // Add a regular bundle <style> without l-e-name attribute (main bundle)
      const regularStyle = document.createElement('style');
      regularStyle.textContent = '.placeholder-regular{color:blue;}';
      shadowRoot.appendChild(regularStyle);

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
        'view .item[data-active="1"] {',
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
      // 150rpx -> calc(150 * var(--rpx-unit))
      expect(compiledWebCss).toMatch(
        /calc\(\s*150\s*\*\s*var\(--rpx-unit\)\s*\)/,
      );
      // display: linear -> --lynx-display:linear + display:flex
      expect(compiledWebCss).toContain('--lynx-display:linear');
      expect(compiledWebCss).toContain('display:flex');
      // linear-weight & flex preserved / transformed by WASM
      expect(compiledWebCss).toContain('--lynx-linear-weight:1');
      expect(compiledWebCss).toContain('flex:');
      // view -> x-view
      expect(compiledWebCss).toContain('x-view');
      // [data-active="1"] MUST NOT be double-bracketed
      expect(compiledWebCss).toContain('[data-active="1"]');
      expect(compiledWebCss).not.toContain('[[data-active="1"]]');
      // CSS custom property & var() preserved
      expect(compiledWebCss).toContain('--theme:#f00');
      expect(compiledWebCss).toContain('var(--theme)');
      // Inspector sheet must NOT restrict to :not([l-e-name])
      expect(compiledWebCss).not.toContain(':not([l-e-name])');

      // @font-face synced to paired <style data-lynx-cdp-fontface="..."> on <lynx-view> light DOM
      const fontFaceEl = view.querySelector(
        `style[data-lynx-cdp-fontface="${inspectorId}"]`,
      );
      expect(fontFaceEl).not.toBeNull();
      expect(fontFaceEl!.textContent).toContain('@font-face');
      expect(fontFaceEl!.textContent).toContain('LynxFont');

      // Verify inspector sheet matches BOTH normal and lazy-bundle elements
      const wrapper = document.createElement('x-view');
      wrapper.appendChild(normalEl);
      wrapper.appendChild(lazyEl);
      page.appendChild(wrapper);

      const { root } = await session.send('DOM.getDocument', { depth: -1 });
      const normalNode = findCDPNode(
        root,
        (n) =>
          n.localName === 'x-view'
          && n.attributes?.includes('item') === true
          && n.attributes?.includes('l-e-name') === false,
      )!;
      const lazyNode = findCDPNode(
        root,
        (n) =>
          n.localName === 'x-view'
          && n.attributes?.includes('lazy.js') === true,
      )!;

      const normalMatched = await session.send('CSS.getMatchedStylesForNode', {
        nodeId: normalNode.nodeId,
      });
      const lazyMatched = await session.send('CSS.getMatchedStylesForNode', {
        nodeId: lazyNode.nodeId,
      });

      const normalInspectorRule = normalMatched.matchedCSSRules?.find(
        (m) => m.rule.styleSheetId === inspectorId,
      );
      const lazyInspectorRule = lazyMatched.matchedCSSRules?.find(
        (m) => m.rule.styleSheetId === inspectorId,
      );
      expect(normalInspectorRule).toBeDefined();
      expect(normalInspectorRule!.rule.origin).toBe('inspector');
      expect(normalInspectorRule!.rule.selectorList.text).toBe(
        'view .item[data-active="1"]',
      );
      expect(lazyInspectorRule).toBeDefined();

      // Now compile the same Lynx CSS into a REGULAR stylesheet and verify scoping keeps :not([l-e-name])
      // First discover the regular stylesheet id via getMatchedStylesForNode
      normalEl.classList.add('placeholder-regular');
      const regularMatchedBefore = await session.send(
        'CSS.getMatchedStylesForNode',
        { nodeId: normalNode.nodeId },
      );
      const regularRuleBefore = regularMatchedBefore.matchedCSSRules?.find(
        (m) => m.rule.selectorList.text.includes('.placeholder-regular'),
      );
      expect(regularRuleBefore).toBeDefined();
      const regularSheetId = regularRuleBefore!.rule.styleSheetId!;

      await session.send('CSS.setStyleSheetText', {
        styleSheetId: regularSheetId,
        text: 'view .item { color: purple; }',
      });
      expect(regularStyle.textContent).toContain(':not([l-e-name])');

      const normalAfterRegular = await session.send(
        'CSS.getMatchedStylesForNode',
        { nodeId: normalNode.nodeId },
      );
      const lazyAfterRegular = await session.send(
        'CSS.getMatchedStylesForNode',
        { nodeId: lazyNode.nodeId },
      );
      expect(
        normalAfterRegular.matchedCSSRules?.some(
          (m) => m.rule.styleSheetId === regularSheetId,
        ),
      ).toBe(true);
      expect(
        lazyAfterRegular.matchedCSSRules?.some(
          (m) => m.rule.styleSheetId === regularSheetId,
        ),
      ).toBe(false);

      // Also verify lazy-bundle named <style name="lazy.js"> scopes with [l-e-name="lazy.js"]
      const lazyStyle = document.createElement('style');
      lazyStyle.setAttribute('name', 'lazy.js');
      lazyStyle.textContent = '.lazy-seed[l-e-name="lazy.js"]{color:orange;}';
      shadowRoot.appendChild(lazyStyle);
      lazyEl.classList.add('lazy-seed');

      const lazySeedMatched = await session.send(
        'CSS.getMatchedStylesForNode',
        { nodeId: lazyNode.nodeId },
      );
      const lazySheetId = lazySeedMatched.matchedCSSRules?.find((m) =>
        m.rule.selectorList.text.includes('.lazy-seed')
      )?.rule.styleSheetId!;
      expect(lazySheetId).toBeDefined();

      await session.send('CSS.setStyleSheetText', {
        styleSheetId: lazySheetId,
        text: 'view .item { padding: 12rpx; }',
      });
      expect(lazyStyle.textContent).toContain('[l-e-name="lazy.js"]');

      // Removing @font-face cleans up the paired light-DOM <style>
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
      ).rejects.toMatchObject({
        name: 'CDPProtocolError',
        code: -32000,
      });
      await expect(
        session.send('CSS.setStyleSheetText', {
          styleSheetId: 'missing-sheet',
          text: '.a { color: red; }',
        }),
      ).rejects.toMatchObject({
        name: 'CDPProtocolError',
        code: -32000,
      });
    });

    test('CSS.getMatchedStylesForNode returns authored rules with 0-based SourceRanges, decoded rules, inlineStyle, pseudoElements, and inherited rules', async () => {
      const { view, shadowRoot, page } = createMountedLynxView();

      const bundleStyle = document.createElement('style');
      bundleStyle.textContent = [
        '.ancestor:not([l-e-name]){font-size:16px;}',
        '.field:not([l-e-name])::before{content:"*";}',
        '.field:not([l-e-name])::part(input)::placeholder{color:gray;}',
      ].join('\n');
      shadowRoot.appendChild(bundleStyle);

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
      const inspectorSource = [
        '.field {',
        '  width: 240rpx;',
        '  display: linear;',
        '}',
        '.field::placeholder {',
        '  color: silver;',
        '}',
      ].join('\n');
      await session.send('CSS.setStyleSheetText', {
        styleSheetId: inspectorId,
        text: inspectorSource,
      });

      const { root } = await session.send('DOM.getDocument', { depth: -1 });
      const fieldNode = findCDPNode(
        root,
        (n) => n.localName === 'x-input',
      )!;

      const matched = await session.send('CSS.getMatchedStylesForNode', {
        nodeId: fieldNode.nodeId,
      });

      // inlineStyle
      expect(matched.inlineStyle?.styleSheetId).toBe(
        `inline:${fieldNode.backendNodeId}`,
      );
      expect(matched.inlineStyle?.cssProperties).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: 'margin-top',
            value: '8px',
          }),
        ]),
      );

      // Authored Lynx rule from inspector stylesheet with accurate 0-based SourceRange
      const inspectorMatch = matched.matchedCSSRules?.find(
        (m) => m.rule.styleSheetId === inspectorId,
      );
      expect(inspectorMatch).toBeDefined();
      expect(inspectorMatch!.rule.selectorList.text).toBe('.field');
      expect(inspectorMatch!.rule.style.range).toEqual({
        startLine: 0,
        startColumn: 8,
        endLine: 3,
        endColumn: 0,
      });
      const widthProp = inspectorMatch!.rule.style.cssProperties.find(
        (p) => p.name === 'width',
      );
      expect(widthProp).toMatchObject({
        name: 'width',
        value: '240rpx',
        range: {
          startLine: 1,
          startColumn: 2,
          endLine: 1,
          endColumn: 16,
        },
      });
      const displayProp = inspectorMatch!.rule.style.cssProperties.find(
        (p) => p.name === 'display',
      );
      expect(displayProp).toMatchObject({
        name: 'display',
        value: 'linear',
      });

      // pseudoElements: ::before and ::placeholder (including ::part(input)::placeholder)
      const beforePseudo = matched.pseudoElements?.find(
        (p) => p.pseudoType === 'before',
      );
      expect(beforePseudo).toBeDefined();
      expect(beforePseudo!.matches).toHaveLength(1);

      const placeholderPseudo = matched.pseudoElements?.find(
        (p) => p.pseudoType === 'placeholder',
      );
      expect(placeholderPseudo).toBeDefined();
      expect(placeholderPseudo!.matches.length).toBeGreaterThanOrEqual(2);

      // inherited: includes ancestor inlineStyle and ancestor matchedCSSRules
      expect(matched.inherited).toBeDefined();
      expect(matched.inherited!.length).toBeGreaterThanOrEqual(1);
      const firstAncestor = matched.inherited![0]!;
      expect(firstAncestor.inlineStyle?.cssProperties).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'line-height', value: '24px' }),
        ]),
      );
      expect(
        firstAncestor.matchedCSSRules.some((m) =>
          m.rule.selectorList.text.includes('.ancestor')
        ),
      ).toBe(true);
    });

    test('CSS.setStyleTexts edits inlineStyle, lynx-source sheets, decoded-web-css sheets without double-scoping, and validates transactionally', async () => {
      const { view, shadowRoot, page } = createMountedLynxView();

      const bundleStyle = document.createElement('style');
      bundleStyle.textContent =
        '.untouched:not([l-e-name]){color:red;}\n.editable:not([l-e-name]){width:10px;}';
      shadowRoot.appendChild(bundleStyle);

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
      expect(editInline1.styles[0]!.cssText).toBe(
        'width: 200rpx; display: linear;',
      );

      // DOM style attribute receives transformed Web CSS
      const domStyleAfter1 = box.getAttribute('style') ?? '';
      expect(domStyleAfter1).toMatch(
        /calc\(\s*200\s*\*\s*var\(--rpx-unit\)\s*\)/,
      );
      expect(domStyleAfter1).toContain('--lynx-display:linear');
      expect(domStyleAfter1).toContain('display:flex');

      // Subsequent getMatchedStylesForNode preserves authored Lynx CSS
      const matchedAfterInline1 = await session.send(
        'CSS.getMatchedStylesForNode',
        { nodeId: boxNode.nodeId },
      );
      expect(matchedAfterInline1.inlineStyle?.cssText).toBe(
        'width: 200rpx; display: linear;',
      );
      const inlineWidthProp = matchedAfterInline1.inlineStyle!.cssProperties
        .find((p) => p.name === 'width')!;
      expect(inlineWidthProp.value).toBe('200rpx');

      // Repeated edit on inlineStyle MUST NOT clobber `display: linear` into `flex`
      await session.send('CSS.setStyleTexts', {
        edits: [
          {
            styleSheetId: inlineSheetId,
            range: inlineWidthProp.range!,
            text: 'width: 300rpx;',
          },
        ],
      });
      const matchedAfterInline2 = await session.send(
        'CSS.getMatchedStylesForNode',
        { nodeId: boxNode.nodeId },
      );
      expect(matchedAfterInline2.inlineStyle?.cssText).toBe(
        'width: 300rpx; display: linear;',
      );
      const displayInlineProp = matchedAfterInline2.inlineStyle!.cssProperties
        .find((p) => p.name === 'display');
      expect(displayInlineProp?.value).toBe('linear');
      expect(box.getAttribute('style')).toMatch(
        /calc\(\s*300\s*\*\s*var\(--rpx-unit\)\s*\)/,
      );
      expect(box.getAttribute('style')).toContain('--lynx-display:linear');

      // 2. Edit a rule in a `lynx-source` stylesheet using SourceRange from getMatchedStylesForNode
      const { styleSheetId: inspectorId } = await session.send(
        'CSS.createStyleSheet',
        {},
      );
      await session.send('CSS.setStyleSheetText', {
        styleSheetId: inspectorId,
        text: '.editable {\n  height: 80rpx;\n}',
      });
      const matchedForInspector = await session.send(
        'CSS.getMatchedStylesForNode',
        { nodeId: boxNode.nodeId },
      );
      const inspectorRule = matchedForInspector.matchedCSSRules!.find(
        (m) => m.rule.styleSheetId === inspectorId,
      )!;
      const heightProp = inspectorRule.rule.style.cssProperties.find(
        (p) => p.name === 'height',
      )!;

      const editInspector = await session.send('CSS.setStyleTexts', {
        edits: [
          {
            styleSheetId: inspectorId,
            range: heightProp.range!,
            text: 'height: 160rpx;',
          },
        ],
      });
      expect(
        editInspector.styles[0]!.cssProperties.find((p) => p.name === 'height')
          ?.value,
      ).toBe('160rpx');
      const inspectorStyleEl = shadowRoot.querySelector(
        `style[${CDP_INSPECTOR_STYLE_ATTRIBUTE}="inspector"]`,
      )!;
      expect(inspectorStyleEl.textContent).toMatch(
        /calc\(\s*160\s*\*\s*var\(--rpx-unit\)\s*\)/,
      );

      // 3. Edit a rule in a pre-existing `decoded-web-css` bundle <style> element
      const bundleRuleMatch = matchedForInspector.matchedCSSRules!.find((m) =>
        m.rule.selectorList.text.includes('.editable:not([l-e-name])')
      )!;
      const bundleSheetId = bundleRuleMatch.rule.styleSheetId!;
      const bundleStyleRange = bundleRuleMatch.rule.style.range!;

      await session.send('CSS.setStyleTexts', {
        edits: [
          {
            styleSheetId: bundleSheetId,
            range: bundleStyleRange,
            text: 'width: 120rpx; display: linear;',
          },
        ],
      });

      const updatedBundleCss = bundleStyle.textContent ?? '';
      // Edited declaration is transformed from Lynx CSS to Web CSS
      expect(updatedBundleCss).toMatch(
        /calc\(\s*120\s*\*\s*var\(--rpx-unit\)\s*\)/,
      );
      expect(updatedBundleCss).toContain('--lynx-display:linear');
      expect(updatedBundleCss).toContain('display:flex');
      // Untouched rule is preserved intact without double-scoping :not([l-e-name])
      expect(updatedBundleCss).toContain(
        '.untouched:not([l-e-name]){color:red;}',
      );
      expect(updatedBundleCss).not.toContain(
        ':not([l-e-name]):not([l-e-name])',
      );

      // 4. Transactional validation: invalid second edit leaves first edit unapplied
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
      ).rejects.toMatchObject({
        name: 'CDPProtocolError',
        code: -32602,
      });

      expect(box.getAttribute('style')).toBe(styleBeforeRollback);
      expect(inspectorStyleEl.textContent).toBe(inspectorBeforeRollback);

      // Invalid styleSheetId in second edit also rolls back transactionally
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
      ).rejects.toMatchObject({
        name: 'CDPProtocolError',
        code: -32000,
      });
      expect(box.getAttribute('style')).toBe(styleBeforeRollback);
    });
  });

  describe('Overlay Domain', () => {
    test('Overlay.highlightNode renders SVG box model layers & tooltip synchronously, tracks dynamic scroll/lynxscroll/resize/DOM mutations, and clears on hideHighlight / disable', async () => {
      const { view, page } = createMountedLynxView();

      // Ancestor <x-scroll-view> with its own shadowRoot to verify non-composed scroll tracking
      const scrollView = document.createElement('x-scroll-view');
      const scrollShadow = scrollView.shadowRoot
        ?? scrollView.attachShadow({ mode: 'open' });
      if (!scrollShadow.querySelector('slot')) {
        const scrollSlot = document.createElement('slot');
        scrollShadow.appendChild(scrollSlot);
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

      // Mounted synchronously
      const overlayContainer = document.querySelector(
        `[${CDP_OVERLAY_ATTRIBUTE}="true"]`,
      );
      expect(overlayContainer).not.toBeNull();
      const svg = overlayContainer!.querySelector('svg');
      expect(svg).not.toBeNull();

      const marginPath = svg!.querySelector(
        'path[data-lynx-cdp-layer="margin"]',
      );
      const borderPath = svg!.querySelector(
        'path[data-lynx-cdp-layer="border"]',
      );
      const paddingPath = svg!.querySelector(
        'path[data-lynx-cdp-layer="padding"]',
      );
      const contentPath = svg!.querySelector(
        'path[data-lynx-cdp-layer="content"]',
      );
      expect(marginPath?.getAttribute('fill')).toBe(
        'rgba(246, 178, 107, 0.66)',
      );
      expect(borderPath?.getAttribute('fill')).toBe(
        'rgba(255, 229, 153, 0.66)',
      );
      expect(paddingPath?.getAttribute('fill')).toBe(
        'rgba(147, 196, 125, 0.55)',
      );
      expect(contentPath?.getAttribute('fill')).toBe(
        'rgba(111, 168, 220, 0.66)',
      );
      // Content inset by border(2) + padding(6) = 8 on each side
      expect(contentPath?.getAttribute('d')).toBe(
        'M 58 68 L 162 68 L 162 132 L 58 132 Z',
      );

      // Tooltip with tag#id.class and W × H
      const tooltip = svg!.querySelector('[data-lynx-cdp-tooltip="true"]');
      expect(tooltip).not.toBeNull();
      expect(tooltip!.textContent).toContain('x-view#hero.card.active');
      expect(tooltip!.textContent).toContain('120 × 80');

      // 1. Dynamic update on scroll inside ancestor <x-scroll-view>'s shadowRoot
      currentRect = { left: 50, top: 20, width: 120, height: 80 };
      scrollShadow.dispatchEvent(new Event('scroll'));
      await waitNextFrame();
      expect(
        svg!
          .querySelector('path[data-lynx-cdp-layer="content"]')
          ?.getAttribute('d'),
      ).toBe('M 58 28 L 162 28 L 162 92 L 58 92 Z');

      // 2. Dynamic update on lynxscroll inside shadowRoot
      currentRect = { left: 70, top: 30, width: 120, height: 80 };
      scrollShadow.dispatchEvent(new Event('lynxscroll'));
      await waitNextFrame();
      expect(
        svg!
          .querySelector('path[data-lynx-cdp-layer="content"]')
          ?.getAttribute('d'),
      ).toBe('M 78 38 L 182 38 L 182 102 L 78 102 Z');

      // 3. Dynamic update on window resize
      currentRect = { left: 80, top: 40, width: 140, height: 90 };
      window.dispatchEvent(new Event('resize'));
      await waitNextFrame();
      expect(
        svg!
          .querySelector('path[data-lynx-cdp-layer="content"]')
          ?.getAttribute('d'),
      ).toBe('M 88 48 L 212 48 L 212 122 L 88 122 Z');
      expect(
        svg!.querySelector('[data-lynx-cdp-tooltip="true"]')?.textContent,
      ).toContain('140 × 90');

      // 4. Dynamic update on DOM mutation inside <lynx-view> shadowRoot
      currentRect = { left: 100, top: 50, width: 140, height: 90 };
      box.setAttribute('data-moved', 'true');
      await flushMicrotasks();
      await waitNextFrame();
      expect(
        svg!
          .querySelector('path[data-lynx-cdp-layer="content"]')
          ?.getAttribute('d'),
      ).toBe('M 108 58 L 232 58 L 232 132 L 108 132 Z');

      // hideHighlight removes overlay cleanly
      await expect(session.send('Overlay.hideHighlight')).resolves.toEqual({});
      expect(
        document.querySelector(`[${CDP_OVERLAY_ATTRIBUTE}="true"]`),
      ).toBeNull();

      // Re-highlight via backendNodeId and selector, then disable removes overlay cleanly
      await session.send('Overlay.highlightNode', {
        backendNodeId: boxNode.backendNodeId,
        highlightConfig: {
          contentColor: { r: 10, g: 20, b: 30, a: 0.5 },
        },
      });
      expect(
        document.querySelector(`[${CDP_OVERLAY_ATTRIBUTE}="true"]`),
      ).not.toBeNull();
      await session.send('Overlay.highlightNode', {
        selector: '#hero',
        highlightConfig: {
          contentColor: { r: 20, g: 30, b: 40, a: 0.5 },
        },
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

    function createMockStream(): {
      stream: MediaStream;
      track: MockTrack;
    } {
      const listeners = new Set<() => void>();
      const track: MockTrack = {
        readyState: 'live',
        stop: rstest.fn(() => {
          track.readyState = 'ended';
        }),
        addEventListener(type: string, cb: () => void) {
          if (type === 'ended') {
            listeners.add(cb);
          }
        },
        removeEventListener(type: string, cb: () => void) {
          if (type === 'ended') {
            listeners.delete(cb);
          }
        },
        triggerEnded() {
          track.readyState = 'ended';
          for (const cb of Array.from(listeners)) {
            cb();
          }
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
        window.navigator,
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
          window.navigator,
          'mediaDevices',
          originalMediaDevices,
        );
      } else {
        delete (window.navigator as unknown as Record<string, unknown>)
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
      getDisplayMedia?: ReturnType<typeof rstest.fn>;
      onDrawImage?: (...args: unknown[]) => void;
    }) {
      const videoWidth = opts?.videoWidth ?? 1600;
      const videoHeight = opts?.videoHeight ?? 1200;
      const viewportWidth = opts?.viewportWidth ?? 800;
      const viewportHeight = opts?.viewportHeight ?? 600;
      const dpr = opts?.devicePixelRatio ?? 2;

      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        value: viewportWidth,
      });
      Object.defineProperty(window, 'innerHeight', {
        configurable: true,
        value: viewportHeight,
      });
      Object.defineProperty(window, 'devicePixelRatio', {
        configurable: true,
        value: dpr,
      });

      const createdStreams: Array<{ stream: MediaStream; track: MockTrack }> =
        [];
      const getDisplayMedia = opts?.getDisplayMedia
        ?? rstest.fn(async () => {
          const entry = createMockStream();
          createdStreams.push(entry);
          return entry.stream;
        });

      Object.defineProperty(window.navigator, 'mediaDevices', {
        configurable: true,
        value: { getDisplayMedia },
      });

      rstest
        .spyOn(window.HTMLMediaElement.prototype, 'readyState', 'get')
        .mockReturnValue(4);
      rstest
        .spyOn(window.HTMLVideoElement.prototype, 'videoWidth', 'get')
        .mockReturnValue(videoWidth);
      rstest
        .spyOn(window.HTMLVideoElement.prototype, 'videoHeight', 'get')
        .mockReturnValue(videoHeight);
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
        videoWidth: 1600,
        videoHeight: 1200,
        viewportWidth: 800,
        viewportHeight: 600,
        devicePixelRatio: 2,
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

      // Mount an active overlay before capture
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

      // 1. Default png capture
      const pngResult = await session.send('Page.captureScreenshot');
      expect(mocks.getDisplayMedia).toHaveBeenCalledTimes(1);
      expect(mocks.toDataURL).toHaveBeenLastCalledWith('image/png', undefined);
      expect(Buffer.from(pngResult.data, 'base64').toString('utf8')).toBe(
        'image/png:default',
      );
      expect(overlayVisibilityDuringDraw[0]).toBe('hidden');
      // Restored after capture
      expect(overlayEl.style.getPropertyValue('visibility')).toBe('');

      // 2. jpeg with quality: 80 (reuses cached live stream!)
      const jpegResult = await session.send('Page.captureScreenshot', {
        format: 'jpeg',
        quality: 80,
      });
      expect(mocks.getDisplayMedia).toHaveBeenCalledTimes(1);
      expect(mocks.toDataURL).toHaveBeenLastCalledWith('image/jpeg', 0.8);
      expect(Buffer.from(jpegResult.data, 'base64').toString('utf8')).toBe(
        'image/jpeg:0.8',
      );

      // 3. webp with quality: 50 and clip: { x, y, width, height, scale }
      // viewport 800x600 -> video 1600x1200 => scaleX=2, scaleY=2, dpr=2
      // clip { x: 10, y: 20, width: 100, height: 50, scale: 1.5 }
      // sx=20, sy=40, sw=200, sh=100; destW=round(100*1.5*2)=300, destH=round(50*1.5*2)=150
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

      // 4. Ending the live track (via readyState or 'ended' event) forces re-requesting a fresh MediaStream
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

      // 6. New capture after disable acquires a 4th stream, which session.dispose() stops
      await session.send('Page.captureScreenshot');
      expect(mocks.getDisplayMedia).toHaveBeenCalledTimes(4);
      session.dispose();
      expect(mocks.createdStreams[3]!.track.stop).toHaveBeenCalledTimes(1);
    });

    test('Page.captureScreenshot rejects invalid format, invalid quality, invalid clip, and missing/denied getDisplayMedia', async () => {
      const { view } = createMountedLynxView();
      const session = trackSession(createCDPSession(view));

      // Invalid format
      await expect(
        session.send('Page.captureScreenshot', {
          format: 'gif' as unknown as 'png',
        }),
      ).rejects.toMatchObject({
        name: 'CDPProtocolError',
        code: -32602,
      });

      // Invalid quality
      await expect(
        session.send('Page.captureScreenshot', {
          format: 'jpeg',
          quality: 150,
        }),
      ).rejects.toMatchObject({
        name: 'CDPProtocolError',
        code: -32602,
      });
      await expect(
        session.send('Page.captureScreenshot', {
          format: 'jpeg',
          quality: -5,
        }),
      ).rejects.toMatchObject({
        name: 'CDPProtocolError',
        code: -32602,
      });

      // Invalid clip
      await expect(
        session.send('Page.captureScreenshot', {
          clip: { x: 0, y: 0, width: 0, height: 100, scale: 1 },
        }),
      ).rejects.toMatchObject({
        name: 'CDPProtocolError',
        code: -32602,
      });
      await expect(
        session.send('Page.captureScreenshot', {
          clip: { x: 0, y: 0, width: 100, height: 100, scale: 0 },
        }),
      ).rejects.toMatchObject({
        name: 'CDPProtocolError',
        code: -32602,
      });

      // Missing navigator.mediaDevices.getDisplayMedia
      Object.defineProperty(window.navigator, 'mediaDevices', {
        configurable: true,
        value: undefined,
      });
      await expect(
        session.send('Page.captureScreenshot'),
      ).rejects.toBeInstanceOf(CDPProtocolError);
      await expect(
        session.send('Page.captureScreenshot'),
      ).rejects.toMatchObject({
        code: -32000,
      });

      // Denied getDisplayMedia permission
      Object.defineProperty(window.navigator, 'mediaDevices', {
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
