// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  CDP_INSPECTOR_STYLE_ATTRIBUTE,
  CDP_OVERLAY_ATTRIBUTE,
  CDPProtocolError,
} from './types.js';
import type {
  BackendNode,
  BoxModel,
  CDPEventMap,
  CDPNode,
  DOMNodeResolver,
  GetBoxModelParams,
  GetBoxModelResult,
  GetDocumentParams,
  GetDocumentResult,
  GetNodeForLocationParams,
  GetNodeForLocationResult,
  OverlayController,
  Quad,
} from './types.js';

let nextFrameCounter = 1;

function parsePx(value: string | undefined): number {
  if (!value) {
    return 0;
  }
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function rectToQuad(
  left: number,
  top: number,
  right: number,
  bottom: number,
): Quad {
  return [left, top, right, top, right, bottom, left, bottom];
}

function getRectBounds(rect: DOMRect | DOMRectReadOnly): {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
} {
  const left = rect.left;
  const top = rect.top;
  const width = rect.width;
  const height = rect.height;
  const right = typeof rect.right === 'number' ? rect.right : left + width;
  const bottom = typeof rect.bottom === 'number' ? rect.bottom : top + height;
  return { left, top, right, bottom, width, height };
}

function pointInRect(
  x: number,
  y: number,
  rect: {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  },
): boolean {
  return (
    rect.width > 0
    && rect.height > 0
    && x >= rect.left
    && x <= rect.right
    && y >= rect.top
    && y <= rect.bottom
  );
}

/**
 * Implements the CDP `DOM` domain for a `<lynx-view>` element.
 */
export class DOMDomain implements DOMNodeResolver {
  readonly lynxView: HTMLElement;
  readonly frameId: string;

  readonly #emitEvent: <E extends keyof CDPEventMap>(
    event: E,
    params: CDPEventMap[E],
  ) => void;
  readonly #getOverlay?: () => OverlayController | undefined;
  readonly #onDocumentReset?: () => void;

  #enabled = false;
  #disposed = false;

  // Monotonically increasing across disable() and reloads so stale nodeIds never collide.
  #nextNodeId = 1;
  #nextBackendNodeId = 1;

  // Active document-epoch nodeId tables.
  #idToNode = new Map<number, Node>();
  #nodeToId = new Map<Node, number>();

  // Synthetic #document root identifiers for the current epoch.
  #documentRootNodeId: number | null = null;
  #documentRootBackendNodeId: number;

  // Stable backendNodeId mappings.
  #nodeToBackendId = new WeakMap<Node, number>();
  #backendIdToNode = new Map<number, Node>();

  // Reload / shadowRoot tracking.
  #observedShadowRoot: ShadowRoot | null = null;
  #shadowObserver: MutationObserver | null = null;
  #currentPageEl: Element | null = null;
  #emittedForPageEl: Element | null = null;
  #pendingDocumentUpdated = false;
  #hasIssuedNodes = false;

  constructor(
    lynxView: HTMLElement,
    emitEvent: <E extends keyof CDPEventMap>(
      event: E,
      params: CDPEventMap[E],
    ) => void,
    getOverlay?: () => OverlayController | undefined,
    onDocumentReset?: () => void,
  ) {
    this.lynxView = lynxView;
    this.frameId = `lynx-frame-${nextFrameCounter++}`;
    this.#emitEvent = emitEvent;
    this.#getOverlay = getOverlay;
    this.#onDocumentReset = onDocumentReset;
    this.#documentRootBackendNodeId = this.#nextBackendNodeId++;

    this.lynxView.addEventListener('load', this.#handleLoad);
    this.#ensureShadowObserver();
    this.#currentPageEl = this.#getPageRoot();
  }

  enable(): Record<string, never> {
    this.#enabled = true;
    this.#ensureShadowObserver();
    if (this.#currentPageEl === null) {
      this.#currentPageEl = this.#getPageRoot();
    }
    return {};
  }

  disable(): Record<string, never> {
    this.#enabled = false;
    this.#clearNodeIds();
    this.#getOverlay?.()?.hideHighlight();
    return {};
  }

  getDocument(params?: GetDocumentParams): GetDocumentResult {
    const depth = params?.depth ?? 1;
    if (
      typeof depth !== 'number'
      || !Number.isInteger(depth)
      || depth < -1
    ) {
      throw new CDPProtocolError('Invalid depth', -32602);
    }
    const pierce = Boolean(params?.pierce);

    this.#ensureShadowObserver();
    if (this.#currentPageEl === null) {
      this.#currentPageEl = this.#getPageRoot();
    }

    if (this.#documentRootNodeId === null) {
      this.#documentRootNodeId = this.#nextNodeId++;
    }
    this.#hasIssuedNodes = true;

    const shadowRoot = this.lynxView.shadowRoot;
    const topLevelNodes = shadowRoot
      ? this.#getFilteredChildren(shadowRoot, true)
      : this.#getFilteredChildren(this.lynxView, true);

    const lynxViewWithUrl = this.lynxView as HTMLElement & { url?: string };
    const documentURL = lynxViewWithUrl.url
      || this.lynxView.getAttribute('url')
      || this.lynxView.ownerDocument.URL
      || '';

    const root: CDPNode = {
      nodeId: this.#documentRootNodeId,
      backendNodeId: this.#documentRootBackendNodeId,
      nodeType: 9,
      nodeName: '#document',
      localName: '',
      nodeValue: '',
      childNodeCount: topLevelNodes.length,
      documentURL,
      baseURL: this.lynxView.ownerDocument.baseURI || '',
      xmlVersion: '',
    };

    if (depth !== 0) {
      const nextDepth = depth === -1 ? -1 : depth - 1;
      root.children = topLevelNodes.map((child) =>
        this.#serializeNode(child, root.nodeId, nextDepth, pierce)
      );
    }

    return { root };
  }

  getNodeForLocation(
    params: GetNodeForLocationParams,
  ): GetNodeForLocationResult {
    if (
      !params
      || typeof params.x !== 'number'
      || typeof params.y !== 'number'
      || !Number.isFinite(params.x)
      || !Number.isFinite(params.y)
    ) {
      throw new CDPProtocolError('Invalid location coordinates', -32602);
    }

    const { x, y } = params;
    const includeUserAgentShadowDOM = Boolean(params.includeUserAgentShadowDOM);
    const ignorePointerEventsNone = Boolean(params.ignorePointerEventsNone);

    const startRoot: Document | ShadowRoot = this.lynxView.shadowRoot
      ?? this.lynxView.ownerDocument;

    let hit = this.#hitTestInRoot(startRoot, x, y, ignorePointerEventsNone);
    if (!hit) {
      throw new CDPProtocolError(
        'Could not find node at given location',
        -32000,
      );
    }

    if (includeUserAgentShadowDOM) {
      const visited = new Set<Element>();
      while (hit && !visited.has(hit)) {
        visited.add(hit);
        const innerShadow = (hit as HTMLElement).shadowRoot;
        if (!innerShadow) {
          break;
        }
        const innerHit = this.#hitTestInRoot(
          innerShadow,
          x,
          y,
          ignorePointerEventsNone,
        );
        if (!innerHit || innerHit === hit) {
          break;
        }
        hit = innerHit;
      }
    }

    const backendNodeId = this.getBackendNodeId(hit);
    const nodeId = this.#getOrAssignNodeId(hit);
    this.#hasIssuedNodes = true;

    return {
      backendNodeId,
      frameId: this.frameId,
      nodeId,
    };
  }

  getBoxModel(params: GetBoxModelParams): GetBoxModelResult {
    const node = this.resolveNode(params);
    return {
      model: this.computeBoxModel(node),
    };
  }

  resolveNode(params: { nodeId?: number; backendNodeId?: number }): Node {
    if (params.nodeId !== undefined) {
      if (
        this.#documentRootNodeId !== null
        && params.nodeId === this.#documentRootNodeId
      ) {
        return this.lynxView.shadowRoot ?? this.lynxView.ownerDocument;
      }
      const node = this.#idToNode.get(params.nodeId);
      if (!node) {
        throw new CDPProtocolError('Could not find node with given id', -32000);
      }
      return node;
    }

    if (params.backendNodeId !== undefined) {
      if (params.backendNodeId === this.#documentRootBackendNodeId) {
        return this.lynxView.shadowRoot ?? this.lynxView.ownerDocument;
      }
      const node = this.#backendIdToNode.get(params.backendNodeId);
      if (!node) {
        throw new CDPProtocolError('Could not find node with given id', -32000);
      }
      return node;
    }

    throw new CDPProtocolError(
      'Either nodeId or backendNodeId must be specified',
      -32602,
    );
  }

  resolveElement(params: { nodeId?: number; backendNodeId?: number }): Element {
    const node = this.resolveNode(params);
    if (node.nodeType !== 1) {
      throw new CDPProtocolError('Node is not an Element', -32000);
    }
    return node as Element;
  }

  getBackendNodeId(node: Node): number {
    const existing = this.#nodeToBackendId.get(node);
    if (existing !== undefined) {
      if (!this.#backendIdToNode.has(existing)) {
        this.#backendIdToNode.set(existing, node);
      }
      return existing;
    }
    const id = this.#nextBackendNodeId++;
    this.#nodeToBackendId.set(node, id);
    this.#backendIdToNode.set(id, node);
    return id;
  }

  computeBoxModel(node: Node): BoxModel {
    if (node.nodeType === 1) {
      const el = node as Element;
      const win = el.ownerDocument.defaultView ?? globalThis;
      const cs = typeof win.getComputedStyle === 'function'
        ? win.getComputedStyle(el)
        : null;

      if (cs && cs.display === 'none') {
        throw new CDPProtocolError('Could not compute box model.', -32000);
      }

      let rawRect: DOMRect | DOMRectReadOnly = el.getBoundingClientRect();
      if (
        cs
        && cs.display === 'contents'
        && rawRect.width === 0
        && rawRect.height === 0
      ) {
        const range = el.ownerDocument.createRange();
        range.selectNodeContents(el);
        rawRect = range.getBoundingClientRect();
      }

      const rect = getRectBounds(rawRect);

      const bt = parsePx(cs?.borderTopWidth);
      const br = parsePx(cs?.borderRightWidth);
      const bb = parsePx(cs?.borderBottomWidth);
      const bl = parsePx(cs?.borderLeftWidth);

      const pt = parsePx(cs?.paddingTop);
      const pr = parsePx(cs?.paddingRight);
      const pb = parsePx(cs?.paddingBottom);
      const pl = parsePx(cs?.paddingLeft);

      const mt = parsePx(cs?.marginTop);
      const mr = parsePx(cs?.marginRight);
      const mb = parsePx(cs?.marginBottom);
      const ml = parsePx(cs?.marginLeft);

      const bLeft = rect.left;
      const bTop = rect.top;
      const bRight = rect.right;
      const bBottom = rect.bottom;

      const pLeft = bLeft + bl;
      const pTop = bTop + bt;
      const pRight = Math.max(pLeft, bRight - br);
      const pBottom = Math.max(pTop, bBottom - bb);

      const cLeft = pLeft + pl;
      const cTop = pTop + pt;
      const cRight = Math.max(cLeft, pRight - pr);
      const cBottom = Math.max(cTop, pBottom - pb);

      const mLeft = bLeft - ml;
      const mTop = bTop - mt;
      const mRight = bRight + mr;
      const mBottom = bBottom + mb;

      return {
        content: rectToQuad(cLeft, cTop, cRight, cBottom),
        padding: rectToQuad(pLeft, pTop, pRight, pBottom),
        border: rectToQuad(bLeft, bTop, bRight, bBottom),
        margin: rectToQuad(mLeft, mTop, mRight, mBottom),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      };
    }

    if (node.nodeType === 3) {
      const doc = node.ownerDocument;
      if (!doc) {
        throw new CDPProtocolError('Could not compute box model.', -32000);
      }
      const range = doc.createRange();
      range.selectNodeContents(node);
      const rect = getRectBounds(range.getBoundingClientRect());
      const content = rectToQuad(rect.left, rect.top, rect.right, rect.bottom);
      const padding = rectToQuad(rect.left, rect.top, rect.right, rect.bottom);
      const border = rectToQuad(rect.left, rect.top, rect.right, rect.bottom);
      const margin = rectToQuad(rect.left, rect.top, rect.right, rect.bottom);
      return {
        content,
        padding,
        border,
        margin,
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      };
    }

    throw new CDPProtocolError('Could not compute box model.', -32000);
  }

  dispose(): void {
    this.#disposed = true;
    this.#enabled = false;
    this.lynxView.removeEventListener('load', this.#handleLoad);
    if (this.#shadowObserver) {
      this.#shadowObserver.disconnect();
      this.#shadowObserver = null;
    }
    this.#observedShadowRoot = null;
    this.#clearNodeIds();
    this.#backendIdToNode.clear();
    this.#currentPageEl = null;
    this.#emittedForPageEl = null;
    this.#pendingDocumentUpdated = false;
  }

  #getOrAssignNodeId(node: Node): number {
    const existing = this.#nodeToId.get(node);
    if (existing !== undefined) {
      return existing;
    }
    const id = this.#nextNodeId++;
    this.#nodeToId.set(node, id);
    this.#idToNode.set(id, node);
    return id;
  }

  #clearNodeIds(): void {
    this.#idToNode.clear();
    this.#nodeToId.clear();
    this.#documentRootNodeId = null;
  }

  #resetDocumentEpoch(): void {
    this.#clearNodeIds();
    this.#backendIdToNode.clear();
    this.#documentRootBackendNodeId = this.#nextBackendNodeId++;
    this.#getOverlay?.()?.onDocumentUpdated();
    this.#onDocumentReset?.();
  }

  #emitDocumentUpdated(): void {
    if (this.#enabled && !this.#disposed) {
      this.#emitEvent('DOM.documentUpdated', {});
    }
  }

  #ensureShadowObserver(): void {
    const MutationObserverCtor =
      this.lynxView.ownerDocument.defaultView?.MutationObserver
        ?? (typeof MutationObserver !== 'undefined'
          ? MutationObserver
          : undefined);
    if (this.#disposed || typeof MutationObserverCtor === 'undefined') {
      return;
    }
    const shadowRoot = this.lynxView.shadowRoot;
    if (!shadowRoot || shadowRoot === this.#observedShadowRoot) {
      return;
    }
    if (this.#shadowObserver) {
      this.#shadowObserver.disconnect();
    }
    this.#observedShadowRoot = shadowRoot;
    this.#shadowObserver = new MutationObserverCtor(() => {
      this.#handleShadowRootMutation();
    });
    this.#shadowObserver.observe(shadowRoot, { childList: true });
  }

  #handleShadowRootMutation(): void {
    if (this.#disposed) {
      return;
    }

    const prevPage = this.#currentPageEl;
    const nextPage = this.#getPageRoot();

    // No change in page root element (e.g., inspector <style>, <link>, or <iframe> added/removed).
    if (nextPage === prevPage) {
      return;
    }

    if (prevPage !== null && nextPage === null) {
      // Teardown phase (e.g., shadowRoot.innerHTML = '' during reload or disconnect).
      // Invalidate old nodeIds immediately so stale queries fail before async mount completes.
      this.#currentPageEl = null;
      this.#emittedForPageEl = null;
      this.#pendingDocumentUpdated = true;
      this.#resetDocumentEpoch();

      if (!this.lynxView.isConnected) {
        queueMicrotask(() => {
          if (
            this.#pendingDocumentUpdated
            && !this.lynxView.isConnected
            && !this.#disposed
          ) {
            this.#pendingDocumentUpdated = false;
            this.#emitDocumentUpdated();
          }
        });
      }
      return;
    }

    if (nextPage !== null) {
      // A new page root has been mounted (either after teardown or direct replacement).
      const shouldNotify = prevPage !== null
        || this.#pendingDocumentUpdated
        || this.#hasIssuedNodes;

      this.#currentPageEl = nextPage;
      this.#pendingDocumentUpdated = false;

      if (shouldNotify) {
        this.#resetDocumentEpoch();
        this.#emittedForPageEl = nextPage;
        this.#emitDocumentUpdated();
      }
    }
  }

  #handleLoad = (): void => {
    if (this.#disposed) {
      return;
    }

    this.#ensureShadowObserver();
    // Flush any queued mutations synchronously so the observer does not double-fire later.
    this.#shadowObserver?.takeRecords();

    const currentPage = this.#getPageRoot();

    // If MutationObserver already emitted DOM.documentUpdated for this exact mounted page,
    // consume the deduplication token and avoid double-emitting or wiping freshly fetched IDs.
    if (currentPage !== null && currentPage === this.#emittedForPageEl) {
      this.#emittedForPageEl = null;
      this.#pendingDocumentUpdated = false;
      return;
    }

    const isReloadOrReplacement = this.#pendingDocumentUpdated
      || this.#hasIssuedNodes
      || (this.#currentPageEl !== null && currentPage !== this.#currentPageEl)
      || (currentPage !== null && currentPage === this.#currentPageEl);

    this.#currentPageEl = currentPage;
    this.#pendingDocumentUpdated = false;
    this.#emittedForPageEl = null;

    if (isReloadOrReplacement) {
      this.#resetDocumentEpoch();
      this.#emitDocumentUpdated();
    }
  };

  #getPageRoot(): Element | null {
    const shadowRoot = this.lynxView.shadowRoot;
    if (!shadowRoot) {
      return null;
    }
    let firstVisual: Element | null = null;
    for (let i = 0; i < shadowRoot.children.length; i++) {
      const child = shadowRoot.children[i];
      if (!child || this.#isInternalShadowPlumbing(child)) {
        continue;
      }
      if (child.getAttribute('part') === 'page') {
        return child;
      }
      if (firstVisual === null) {
        firstVisual = child;
      }
    }
    return firstVisual;
  }

  #isInternalShadowPlumbing(node: Node): boolean {
    if (node.nodeType === 1) {
      const el = node as Element;
      if (
        el.hasAttribute(CDP_OVERLAY_ATTRIBUTE)
        || el.hasAttribute(CDP_INSPECTOR_STYLE_ATTRIBUTE)
      ) {
        return true;
      }
      const tag = el.localName || el.tagName.toLowerCase();
      return tag === 'iframe' || tag === 'link' || tag === 'style';
    }
    if (node.nodeType === 3) {
      return (node.nodeValue ?? '').trim() === '';
    }
    return true;
  }

  #isOverlayElement(node: Node): boolean {
    let current: Node | null = node;
    while (current) {
      if (
        current.nodeType === 1
        && (current as Element).hasAttribute(CDP_OVERLAY_ATTRIBUTE)
      ) {
        return true;
      }
      current = current.parentNode;
    }
    return false;
  }

  #isInsideLynxView(node: Node): boolean {
    let current: Node | null = node;
    while (current) {
      if (current === this.lynxView.shadowRoot) {
        return true;
      }
      if (current === this.lynxView) {
        return !this.lynxView.shadowRoot && node !== this.lynxView;
      }
      if (current.parentNode) {
        current = current.parentNode;
      } else if (
        current.nodeType === 11
        && 'host' in current
        && (current as ShadowRoot).host
      ) {
        current = (current as ShadowRoot).host;
      } else {
        return false;
      }
    }
    return false;
  }

  #getFilteredChildren(parent: Node, isLynxViewShadowRoot: boolean): Node[] {
    const result: Node[] = [];
    const children = parent.childNodes;
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (!child) {
        continue;
      }
      if (isLynxViewShadowRoot) {
        if (!this.#isInternalShadowPlumbing(child)) {
          result.push(child);
        }
        continue;
      }
      if (child.nodeType === 1) {
        const el = child as Element;
        if (
          el.hasAttribute(CDP_OVERLAY_ATTRIBUTE)
          || el.hasAttribute(CDP_INSPECTOR_STYLE_ATTRIBUTE)
        ) {
          continue;
        }
        result.push(child);
      } else if (child.nodeType === 3) {
        if ((child.nodeValue ?? '') !== '') {
          result.push(child);
        }
      } else if (child.nodeType === 8) {
        result.push(child);
      }
    }
    return result;
  }

  #serializeNode(
    node: Node,
    parentId: number,
    remainingDepth: number,
    pierce: boolean,
  ): CDPNode {
    const nodeId = this.#getOrAssignNodeId(node);
    const backendNodeId = this.getBackendNodeId(node);

    const serialized: CDPNode = {
      nodeId,
      parentId,
      backendNodeId,
      nodeType: node.nodeType,
      nodeName: node.nodeName,
      localName: node.nodeType === 1 ? (node as Element).localName : '',
      nodeValue: node.nodeType === 1 ? '' : (node.nodeValue ?? ''),
    };

    if (node.nodeType === 1) {
      const el = node as Element;
      const attrs: string[] = [];
      for (let i = 0; i < el.attributes.length; i++) {
        const attr = el.attributes[i];
        if (attr) {
          attrs.push(attr.name, attr.value);
        }
      }
      serialized.attributes = attrs;

      const filteredChildren = this.#getFilteredChildren(el, false);
      serialized.childNodeCount = filteredChildren.length;

      if (remainingDepth !== 0) {
        const nextDepth = remainingDepth === -1 ? -1 : remainingDepth - 1;
        serialized.children = filteredChildren.map((child) =>
          this.#serializeNode(child, nodeId, nextDepth, pierce)
        );
      }

      const shadowRoot = (el as HTMLElement).shadowRoot;
      if (pierce && shadowRoot) {
        const isNestedLynxView = el.localName === 'lynx-view';
        serialized.shadowRoots = [
          this.#serializeShadowRoot(
            shadowRoot,
            nodeId,
            remainingDepth,
            pierce,
            isNestedLynxView,
          ),
        ];
      }

      if (
        el.localName === 'slot'
        && typeof (el as HTMLSlotElement).assignedNodes === 'function'
      ) {
        const assigned = (el as HTMLSlotElement).assignedNodes({
          flatten: false,
        });
        const distributedNodes: BackendNode[] = assigned.map((
          assignedNode,
        ) => ({
          nodeType: assignedNode.nodeType,
          nodeName: assignedNode.nodeName,
          backendNodeId: this.getBackendNodeId(assignedNode),
        }));
        serialized.distributedNodes = distributedNodes;
      }
    }

    return serialized;
  }

  #serializeShadowRoot(
    shadowRoot: ShadowRoot,
    hostNodeId: number,
    remainingDepth: number,
    pierce: boolean,
    isNestedLynxView: boolean,
  ): CDPNode {
    const nodeId = this.#getOrAssignNodeId(shadowRoot);
    const backendNodeId = this.getBackendNodeId(shadowRoot);
    const filteredChildren = this.#getFilteredChildren(
      shadowRoot,
      isNestedLynxView,
    );

    const serialized: CDPNode = {
      nodeId,
      parentId: hostNodeId,
      backendNodeId,
      nodeType: 11,
      nodeName: '#document-fragment',
      localName: '',
      nodeValue: '',
      shadowRootType: shadowRoot.mode,
      childNodeCount: filteredChildren.length,
    };

    if (remainingDepth !== 0) {
      const nextDepth = remainingDepth === -1 ? -1 : remainingDepth - 1;
      serialized.children = filteredChildren.map((child) =>
        this.#serializeNode(child, nodeId, nextDepth, pierce)
      );
    }

    return serialized;
  }

  #hitTestInRoot(
    root: Document | ShadowRoot,
    x: number,
    y: number,
    ignorePointerEventsNone: boolean,
  ): Element | null {
    const isLynxShadow = root === this.lynxView.shadowRoot;
    let normalHit: Element | null = null;
    let hasNativeHitTest = false;

    if (typeof root.elementsFromPoint === 'function') {
      hasNativeHitTest = true;
      const elements = root.elementsFromPoint(x, y);
      for (let i = 0; i < elements.length; i++) {
        const el = elements[i];
        if (!el) {
          continue;
        }
        if (this.#isValidHitCandidate(el, root, isLynxShadow)) {
          normalHit = el;
          break;
        }
      }
    } else if (typeof root.elementFromPoint === 'function') {
      hasNativeHitTest = true;
      const el = root.elementFromPoint(x, y);
      if (el && this.#isValidHitCandidate(el, root, isLynxShadow)) {
        normalHit = el;
      }
    }

    if (ignorePointerEventsNone) {
      // Native element(s)FromPoint skips pointer-events: none elements, so also
      // check geometric hit candidates inside this root.
      const pointerNoneHit = this.#hitTestByGeometry(
        root,
        x,
        y,
        isLynxShadow,
        true,
        true,
      );
      if (pointerNoneHit) {
        if (!normalHit) {
          return pointerNoneHit;
        }
        // Prefer pointer-events: none element if it is a descendant of normalHit
        // or appears later in document order (painted on top).
        if (
          normalHit.contains(pointerNoneHit)
          || Boolean(
            normalHit.compareDocumentPosition(pointerNoneHit) & 0x04,
          )
        ) {
          return pointerNoneHit;
        }
      }
      if (normalHit) {
        return normalHit;
      }
      if (!hasNativeHitTest) {
        return this.#hitTestByGeometry(root, x, y, isLynxShadow, true, false);
      }
      return null;
    }

    if (normalHit) {
      return normalHit;
    }

    if (!hasNativeHitTest) {
      return this.#hitTestByGeometry(root, x, y, isLynxShadow, false, false);
    }

    return null;
  }

  #isValidHitCandidate(
    el: Element,
    root: Document | ShadowRoot,
    isLynxShadow: boolean,
  ): boolean {
    if (this.#isOverlayElement(el)) {
      return false;
    }
    if (root.nodeType === 11 && !root.contains(el)) {
      return false;
    }
    if (
      isLynxShadow
      && el.parentNode === this.lynxView.shadowRoot
      && this.#isInternalShadowPlumbing(el)
    ) {
      return false;
    }
    if (el === this.lynxView) {
      return false;
    }
    return this.#isInsideLynxView(el);
  }

  #hitTestByGeometry(
    root: Document | ShadowRoot,
    x: number,
    y: number,
    isLynxShadow: boolean,
    ignorePointerEventsNone: boolean,
    onlyPointerEventsNone: boolean,
  ): Element | null {
    const win = this.lynxView.ownerDocument.defaultView ?? globalThis;
    const getCS = typeof win.getComputedStyle === 'function'
      ? (el: Element) => win.getComputedStyle(el)
      : null;

    const searchContainer: Node = root === this.lynxView.ownerDocument
      ? this.lynxView
      : root;

    let best: Element | null = null;

    const walk = (parent: Node, isDirectLynxShadow: boolean): void => {
      const children = parent.childNodes;
      for (let i = 0; i < children.length; i++) {
        const child = children[i];
        if (!child || child.nodeType !== 1) {
          continue;
        }
        const el = child as Element;
        if (this.#isOverlayElement(el)) {
          continue;
        }
        if (isDirectLynxShadow && this.#isInternalShadowPlumbing(el)) {
          continue;
        }

        const cs = getCS ? getCS(el) : null;
        if (cs && cs.display === 'none') {
          continue;
        }

        const isHidden = cs ? cs.visibility === 'hidden' : false;
        const isPointerNone = cs ? cs.pointerEvents === 'none' : false;

        if (!isHidden) {
          const bounds = getRectBounds(el.getBoundingClientRect());
          if (pointInRect(x, y, bounds)) {
            if (onlyPointerEventsNone) {
              if (isPointerNone) {
                best = el;
              }
            } else if (ignorePointerEventsNone || !isPointerNone) {
              best = el;
            }
          }
        }

        walk(el, false);
      }
    };

    walk(searchContainer, isLynxShadow);
    return best;
  }
}
