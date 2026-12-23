// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  CDP_INSPECTOR_STYLE_ATTRIBUTE,
  CDP_OVERLAY_ATTRIBUTE,
  CDPProtocolError,
} from './types.js';
import type {
  BoxModel,
  CDPEventMap,
  CDPNode,
  ContentViewport,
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

type EmitEvent = <E extends keyof CDPEventMap>(
  event: E,
  params: CDPEventMap[E],
) => void;

let nextFrameCounter = 1;
const INTERNAL_PLUMBING_TAGS = new Set(['iframe', 'link', 'style']);
const IGNORE_POINTER_EVENTS_CSS =
  `*:not([${CDP_OVERLAY_ATTRIBUTE}]):not([${CDP_OVERLAY_ATTRIBUTE}] *){pointer-events:auto!important}`;

function fail(message: string, code = -32000): never {
  throw new CDPProtocolError(message, code);
}

function createQuad(
  left: number,
  top: number,
  right: number,
  bottom: number,
): Quad {
  return [left, top, right, top, right, bottom, left, bottom];
}

function insetQuad(
  box: Quad,
  style: CSSStyleDeclaration | null,
  property: 'border' | 'padding' | 'margin',
): Quad {
  if (!style) return [...box] as Quad;
  const suffix = property === 'border' ? '-width' : '';
  const sign = property === 'margin' ? -1 : 1;
  const edge = (side: string) =>
    (Number.parseFloat(style.getPropertyValue(`${property}-${side}${suffix}`))
      || 0) * sign;
  const left = box[0] + edge('left');
  const top = box[1] + edge('top');
  const right = Math.max(left, box[2] - edge('right'));
  const bottom = Math.max(top, box[5] - edge('bottom'));
  return createQuad(left, top, right, bottom);
}

function getRangeRect(node: Node): DOMRect {
  const range = node.ownerDocument!.createRange();
  range.selectNodeContents(node);
  return range.getBoundingClientRect();
}

function isHiddenElement(
  element: Element,
  isShadowRootChild: boolean,
): boolean {
  return element.hasAttribute(CDP_OVERLAY_ATTRIBUTE)
    || element.hasAttribute(CDP_INSPECTOR_STYLE_ATTRIBUTE)
    || (isShadowRootChild && INTERNAL_PLUMBING_TAGS.has(element.localName));
}

function getFilteredChildren(parent: Node, isShadowRoot: boolean): Node[] {
  return Array.from(parent.childNodes).filter((child) => {
    if (child.nodeType === 1) {
      return !isHiddenElement(child as Element, isShadowRoot);
    }
    if (child.nodeType === 3) {
      const text = child.nodeValue ?? '';
      return isShadowRoot ? text.trim() !== '' : text !== '';
    }
    return !isShadowRoot && child.nodeType === 8;
  });
}

function findPageRoot(shadowRoot: ShadowRoot | null): Element | null {
  if (!shadowRoot) return null;
  return shadowRoot.querySelector('[part="page"]')
    ?? getFilteredChildren(shadowRoot, true).find(
      (node): node is Element => node.nodeType === 1,
    )
    ?? null;
}

function isInsideLynxView(lynxView: HTMLElement, node: Node): boolean {
  const shadowRoot = lynxView.shadowRoot;
  if (!shadowRoot) return node !== lynxView && lynxView.contains(node);
  for (let root = node.getRootNode(); root.nodeType === 11 && 'host' in root;) {
    if (root === shadowRoot) return true;
    root = (root as ShadowRoot).host.getRootNode();
  }
  return false;
}

export class DOMDomain implements DOMNodeResolver {
  readonly frameId = `lynx-frame-${nextFrameCounter++}`;
  #enabled = false;
  #pendingUpdate = false;
  #nextId = 1;
  #idToNode = new Map<number, Node>();
  #nodeToId = new Map<Node, number>();
  #docRoot: Node;
  #observedShadowRoot: ShadowRoot | null = null;
  #observer: MutationObserver | null = null;
  #currentPage: Element | null = null;
  #emittedForPage: Element | null = null;

  constructor(
    readonly lynxView: HTMLElement,
    private readonly emitEvent: EmitEvent,
    private readonly getOverlay?: () => OverlayController | undefined,
    private readonly onDocumentReset?: () => void,
  ) {
    this.#docRoot = lynxView.ownerDocument.createDocumentFragment();
    lynxView.addEventListener('load', this.#handleLoad);
    this.#ensureObserver(true);
  }

  enable(): Record<string, never> {
    this.#enabled = true;
    this.#ensureObserver(true);
    return {};
  }

  disable(): Record<string, never> {
    this.#enabled = false;
    this.#reset(false);
    this.getOverlay?.()?.hideHighlight();
    return {};
  }

  getNodeId(node: Node): number {
    let id = this.#nodeToId.get(node);
    if (id === undefined) {
      id = this.#nextId++;
      this.#nodeToId.set(node, id);
      this.#idToNode.set(id, node);
    }
    return id;
  }

  getContentViewport(): ContentViewport {
    const viewRect = this.lynxView.getBoundingClientRect();
    const viewStyle = getComputedStyle(this.lynxView);
    const borderBox = createQuad(
      viewRect.left,
      viewRect.top,
      viewRect.right,
      viewRect.bottom,
    );
    const paddingBox = insetQuad(borderBox, viewStyle, 'border');
    const contentBox = insetQuad(paddingBox, viewStyle, 'padding');
    return {
      left: contentBox[0],
      top: contentBox[1],
      width: contentBox[2] - contentBox[0],
      height: contentBox[5] - contentBox[1],
    };
  }

  getBoxModel(params: GetBoxModelParams): GetBoxModelResult {
    return { model: this.computeBoxModel(this.resolveNode(params)) };
  }

  resolveNode(params: { nodeId?: number; backendNodeId?: number }): Node {
    const id = params.nodeId ?? params.backendNodeId
      ?? fail('Missing nodeId or backendNodeId', -32602);
    if (
      params.nodeId !== undefined
      && params.backendNodeId !== undefined
      && params.nodeId !== params.backendNodeId
    ) {
      fail('Could not find node with given id');
    }
    return this.#idToNode.get(id) ?? fail('Could not find node with given id');
  }

  resolveElement(params: { nodeId?: number; backendNodeId?: number }): Element {
    const node = this.resolveNode(params);
    return node.nodeType === 1
      ? (node as Element)
      : fail('Node is not an Element');
  }

  getDocument(params?: GetDocumentParams): GetDocumentResult {
    const depth = params?.depth ?? 1;
    if (!Number.isInteger(depth) || depth < -1) fail('Invalid depth', -32602);
    this.#ensureObserver(true);
    return {
      root: this.#serializeNode(this.#docRoot, depth, Boolean(params?.pierce)),
    };
  }

  getNodeForLocation(
    params: GetNodeForLocationParams,
  ): GetNodeForLocationResult {
    if (!Number.isFinite(params?.x) || !Number.isFinite(params?.y)) {
      fail('Invalid location coordinates', -32602);
    }
    const viewport = this.getContentViewport();
    const clientX = viewport.left + params.x;
    const clientY = viewport.top + params.y;
    const ignorePointerEvents = Boolean(params.ignorePointerEventsNone);
    const startRoot = this.lynxView.shadowRoot ?? this.lynxView.ownerDocument;
    let hit = this.#hitTest(startRoot, clientX, clientY, ignorePointerEvents)
      ?? fail('Could not find node at given location');
    if (params.includeUserAgentShadowDOM) {
      for (let shadowRoot = (hit as HTMLElement).shadowRoot; shadowRoot;) {
        const inner = this.#hitTest(
          shadowRoot,
          clientX,
          clientY,
          ignorePointerEvents,
        );
        if (!inner || inner === hit) break;
        hit = inner;
        shadowRoot = (hit as HTMLElement).shadowRoot;
      }
    }
    const nodeId = this.getNodeId(hit);
    return { backendNodeId: nodeId, frameId: this.frameId, nodeId };
  }

  computeBoxModel(node: Node): BoxModel {
    const style = node.nodeType === 1
      ? getComputedStyle(node as Element)
      : null;
    if ((node.nodeType !== 3 && !style) || style?.display === 'none') {
      fail('Could not compute box model.');
    }
    let rect = style
      ? (node as Element).getBoundingClientRect()
      : getRangeRect(node);
    if (style?.display === 'contents' && !rect.width && !rect.height) {
      rect = getRangeRect(node);
    }
    const viewport = this.getContentViewport();
    const border = createQuad(
      rect.left - viewport.left,
      rect.top - viewport.top,
      rect.right - viewport.left,
      rect.bottom - viewport.top,
    );
    const padding = insetQuad(border, style, 'border');
    const content = insetQuad(padding, style, 'padding');
    const margin = insetQuad(border, style, 'margin');
    return {
      content,
      padding,
      border,
      margin,
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    };
  }

  dispose(): void {
    this.#enabled = false;
    this.#pendingUpdate = false;
    this.lynxView.removeEventListener('load', this.#handleLoad);
    this.#observer?.disconnect();
    this.#observer = null;
    this.#observedShadowRoot = null;
    this.#reset(false);
  }

  #reset(fullReload: boolean): void {
    this.#idToNode.clear();
    this.#nodeToId.clear();
    if (!fullReload) return;
    this.#docRoot = this.lynxView.ownerDocument.createDocumentFragment();
    this.getOverlay?.()?.onDocumentUpdated();
    this.onDocumentReset?.();
  }

  #ensureObserver(initPage = false): void {
    const shadowRoot = this.lynxView.shadowRoot;
    if (shadowRoot && shadowRoot !== this.#observedShadowRoot) {
      this.#observer?.disconnect();
      this.#observedShadowRoot = shadowRoot;
      this.#observer = new MutationObserver(() => this.#syncDocument(false));
      this.#observer.observe(shadowRoot, { childList: true });
    }
    if (initPage) this.#currentPage ??= findPageRoot(shadowRoot);
  }

  #handleLoad = (): void => this.#syncDocument(true);

  #syncDocument(fromLoad: boolean): void {
    if (fromLoad) {
      this.#ensureObserver();
      this.#observer?.takeRecords();
    }
    const prevPage = this.#currentPage;
    const nextPage = findPageRoot(this.lynxView.shadowRoot);
    if (fromLoad && nextPage && nextPage === this.#emittedForPage) {
      this.#emittedForPage = null;
      this.#pendingUpdate = false;
      return;
    }
    if (!fromLoad && nextPage === prevPage) return;
    const isTeardown = !fromLoad && Boolean(prevPage) && !nextPage;
    const shouldNotify = this.#pendingUpdate
      || this.#idToNode.size > 0
      || Boolean(prevPage)
      || (fromLoad && Boolean(nextPage));
    this.#currentPage = nextPage;
    this.#pendingUpdate = isTeardown;
    this.#emittedForPage = !fromLoad && !isTeardown && shouldNotify
      ? nextPage
      : null;
    if (isTeardown || shouldNotify) this.#reset(true);
    if (!isTeardown && shouldNotify && this.#enabled) {
      this.emitEvent('DOM.documentUpdated', {});
    } else if (isTeardown && !this.lynxView.isConnected) {
      queueMicrotask(() => {
        if (this.#pendingUpdate && !this.lynxView.isConnected) {
          this.#pendingUpdate = false;
          if (this.#enabled) this.emitEvent('DOM.documentUpdated', {});
        }
      });
    }
  }

  #serializeNode(
    node: Node,
    depth: number,
    pierce: boolean,
    parentId?: number,
  ): CDPNode {
    const isDocument = node === this.#docRoot;
    const isElement = !isDocument && node.nodeType === 1;
    const isShadowRoot = !isDocument && node.nodeType === 11;
    const nodeId = this.getNodeId(node);
    const serialized: CDPNode = {
      nodeId,
      ...(parentId !== undefined && { parentId }),
      backendNodeId: nodeId,
      nodeType: isDocument ? 9 : node.nodeType,
      nodeName: isDocument ? '#document' : node.nodeName,
      localName: isElement ? (node as Element).localName : '',
      nodeValue: isElement || isShadowRoot || isDocument
        ? ''
        : (node.nodeValue ?? ''),
    };
    if (!isDocument && !isElement && !isShadowRoot) return serialized;
    const isNestedLynxShadow = isShadowRoot
      && (node as ShadowRoot).host.localName === 'lynx-view';
    const childNodes = getFilteredChildren(
      isDocument ? (this.lynxView.shadowRoot ?? this.lynxView) : node,
      isDocument || isNestedLynxShadow,
    );
    const nextDepth = depth > 0 ? depth - 1 : -1;
    serialized.childNodeCount = childNodes.length;
    if (depth !== 0) {
      serialized.children = childNodes.map((child) =>
        this.#serializeNode(child, nextDepth, pierce, nodeId)
      );
    }
    if (isDocument) {
      const doc = this.lynxView.ownerDocument;
      const lynxUrl = (this.lynxView as { url?: string }).url;
      serialized.documentURL = lynxUrl
        || this.lynxView.getAttribute('url')
        || doc.URL;
      serialized.baseURL = doc.baseURI;
      serialized.xmlVersion = '';
      return serialized;
    }
    if (isShadowRoot) {
      serialized.shadowRootType = (node as ShadowRoot).mode;
      return serialized;
    }
    const element = node as Element;
    const shadowRoot = (element as HTMLElement).shadowRoot;
    serialized.attributes = [...element.attributes].flatMap((attr) => [
      attr.name,
      attr.value,
    ]);
    if (pierce && shadowRoot) {
      serialized.shadowRoots = [
        this.#serializeNode(shadowRoot, depth, pierce, nodeId),
      ];
    }
    if (element.localName === 'slot') {
      serialized.distributedNodes = (element as HTMLSlotElement)
        .assignedNodes()
        .map((assigned) => ({
          nodeType: assigned.nodeType,
          nodeName: assigned.nodeName,
          backendNodeId: this.getNodeId(assigned),
        }));
    }
    return serialized;
  }

  #hitTest(
    root: Document | ShadowRoot,
    clientX: number,
    clientY: number,
    ignorePointerEvents: boolean,
  ): Element | null {
    let styleElement: HTMLStyleElement | undefined;
    if (ignorePointerEvents) {
      styleElement = this.lynxView.ownerDocument.createElement('style');
      styleElement.setAttribute(CDP_INSPECTOR_STYLE_ATTRIBUTE, 'true');
      styleElement.textContent = IGNORE_POINTER_EVENTS_CSS;
      (root.nodeType === 9 ? (root as Document).head : root).appendChild(
        styleElement,
      );
    }
    try {
      const isLynxShadow = root === this.lynxView.shadowRoot;
      return root.elementsFromPoint(clientX, clientY).find((element) =>
        element !== this.lynxView
        && !element.closest(`[${CDP_OVERLAY_ATTRIBUTE}]`)
        && !isHiddenElement(
          element,
          isLynxShadow && element.parentNode === root,
        )
        && (root.nodeType !== 11 || root.contains(element))
        && isInsideLynxView(this.lynxView, element)
      ) ?? null;
    } finally {
      styleElement?.remove();
      if (styleElement) this.#observer?.takeRecords();
    }
  }
}
