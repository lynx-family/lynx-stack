// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  CDP_INSPECTOR_STYLE_ATTRIBUTE,
  CDP_OVERLAY_ATTRIBUTE,
  CDPProtocolError,
} from './types.js';
import type * as CDP from './types.js';

type EmitEvent = <E extends keyof CDP.CDPEventMap>(
  event: E,
  params: CDP.CDPEventMap[E],
) => void;

let nextFrameCounter = 1;
const INTERNAL_PLUMBING_TAGS = new Set(['iframe', 'link', 'style']);
const IGNORE_POINTER_EVENTS_CSS =
  `*:not([${CDP_OVERLAY_ATTRIBUTE}]):not([${CDP_OVERLAY_ATTRIBUTE}] *){pointer-events:auto!important}`;

function fail(message: string, code = -32000): never {
  throw new CDPProtocolError(message, code);
}
function createQuad(l: number, t: number, r: number, b: number): CDP.Quad {
  return [l, t, r, t, r, b, l, b];
}
function insetQuad(
  box: CDP.Quad,
  style: CSSStyleDeclaration | null,
  property: 'border' | 'padding' | 'margin',
): CDP.Quad {
  if (!style) return [...box] as CDP.Quad;
  const suffix = property === 'border' ? '-width' : '';
  const sign = property === 'margin' ? -1 : 1;
  const edge = (side: string) =>
    (Number.parseFloat(style.getPropertyValue(`${property}-${side}${suffix}`))
      || 0) * sign;
  const left = box[0] + edge('left'), top = box[1] + edge('top');
  const right = Math.max(left, box[2] - edge('right'));
  return createQuad(left, top, right, Math.max(top, box[5] - edge('bottom')));
}
function getRangeRect(node: Node): DOMRect {
  const range = node.ownerDocument!.createRange();
  range.selectNodeContents(node);
  return range.getBoundingClientRect();
}
const isHiddenElement = (element: Element, isShadowRootChild: boolean) =>
  element.hasAttribute(CDP_OVERLAY_ATTRIBUTE)
  || element.hasAttribute(CDP_INSPECTOR_STYLE_ATTRIBUTE)
  || (isShadowRootChild && INTERNAL_PLUMBING_TAGS.has(element.localName));
function getFilteredChildren(parent: Node, isShadowRoot: boolean): Node[] {
  return Array.from(parent.childNodes).filter((child) =>
    child.nodeType === 1
      ? !isHiddenElement(child as Element, isShadowRoot)
      : child.nodeType === 3
      ? (isShadowRoot
        ? (child.nodeValue ?? '').trim() !== ''
        : child.nodeValue !== '')
      : !isShadowRoot && child.nodeType === 8
  );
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

export class DOMDomain implements CDP.DOMNodeResolver {
  readonly frameId = `lynx-frame-${nextFrameCounter++}`;
  #enabled = false;
  #nextId = 1;
  #idToNode = new Map<number, Node>();
  #nodeToId = new Map<Node, number>();
  #docRoot: Node;

  constructor(
    readonly lynxView: HTMLElement,
    private readonly emitEvent: EmitEvent,
    private readonly getOverlay?: () => CDP.OverlayController | undefined,
    private readonly onDocumentReset?: () => void,
  ) {
    this.#docRoot = lynxView.ownerDocument.createDocumentFragment();
    lynxView.addEventListener('load', this.#handleLoad);
  }

  enable(): CDP.EmptyResult {
    this.#enabled = true;
    return {};
  }
  disable(): CDP.EmptyResult {
    this.#enabled = false;
    this.#idToNode.clear();
    this.#nodeToId.clear();
    this.getOverlay?.()?.hideHighlight();
    return {};
  }
  reset(notify = true): void {
    this.#idToNode.clear();
    this.#nodeToId.clear();
    this.#docRoot = this.lynxView.ownerDocument.createDocumentFragment();
    this.getOverlay?.()?.onDocumentUpdated();
    this.onDocumentReset?.();
    if (notify && this.#enabled) this.emitEvent('DOM.documentUpdated', {});
  }
  dispose(): void {
    this.#enabled = false;
    this.lynxView.removeEventListener('load', this.#handleLoad);
    this.#idToNode.clear();
    this.#nodeToId.clear();
  }

  getNodeId(node: Node): number {
    let id = this.#nodeToId.get(node);
    if (id === undefined) {
      this.#nodeToId.set(node, id = this.#nextId++);
      this.#idToNode.set(id, node);
    }
    return id;
  }
  getContentViewport(): CDP.ContentViewport {
    const r = this.lynxView.getBoundingClientRect();
    const style = getComputedStyle(this.lynxView);
    const border = createQuad(r.left, r.top, r.right, r.bottom);
    const box = insetQuad(insetQuad(border, style, 'border'), style, 'padding');
    const width = box[2] - box[0], height = box[5] - box[1];
    return { left: box[0], top: box[1], width, height };
  }
  getBoxModel(
    params: CDP.CDPParams<'DOM.getBoxModel'>,
  ): CDP.CDPResult<'DOM.getBoxModel'> {
    return { model: this.computeBoxModel(this.resolveNode(params)) };
  }
  resolveElement(params: { nodeId?: number; backendNodeId?: number }): Element {
    const node = this.resolveNode(params);
    return node.nodeType === 1
      ? (node as Element)
      : fail('Node is not an Element');
  }
  resolveNode(params: { nodeId?: number; backendNodeId?: number }): Node {
    const { nodeId, backendNodeId } = params;
    const id = nodeId ?? backendNodeId
      ?? fail('Missing nodeId or backendNodeId', -32602);
    if (
      nodeId !== undefined && backendNodeId !== undefined
      && nodeId !== backendNodeId
    ) {
      fail('Could not find node with given id');
    }
    return this.#idToNode.get(id) ?? fail('Could not find node with given id');
  }
  getDocument(
    params?: CDP.CDPParams<'DOM.getDocument'>,
  ): CDP.CDPResult<'DOM.getDocument'> {
    const depth = params?.depth ?? 1;
    if (!Number.isInteger(depth) || depth < -1) fail('Invalid depth', -32602);
    return {
      root: this.#serializeNode(this.#docRoot, depth, Boolean(params?.pierce)),
    };
  }
  getNodeForLocation(
    params: CDP.CDPParams<'DOM.getNodeForLocation'>,
  ): CDP.CDPResult<'DOM.getNodeForLocation'> {
    if (!Number.isFinite(params?.x) || !Number.isFinite(params?.y)) {
      fail('Invalid location coordinates', -32602);
    }
    const vp = this.getContentViewport();
    const clientX = vp.left + params.x, clientY = vp.top + params.y;
    const ignorePE = Boolean(params.ignorePointerEventsNone);
    const root = this.lynxView.shadowRoot ?? this.lynxView.ownerDocument;
    let hit = this.#hitTest(root, clientX, clientY, ignorePE)
      ?? fail('Could not find node at given location');
    if (params.includeUserAgentShadowDOM) {
      for (let sr = (hit as HTMLElement).shadowRoot; sr;) {
        const inner = this.#hitTest(sr, clientX, clientY, ignorePE);
        if (!inner || inner === hit) break;
        sr = ((hit = inner) as HTMLElement).shadowRoot;
      }
    }
    const nodeId = this.getNodeId(hit);
    return { backendNodeId: nodeId, frameId: this.frameId, nodeId };
  }
  computeBoxModel(node: Node): CDP.BoxModel {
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
    const vp = this.getContentViewport();
    const border = createQuad(
      rect.left - vp.left,
      rect.top - vp.top,
      rect.right - vp.left,
      rect.bottom - vp.top,
    );
    const padding = insetQuad(border, style, 'border');
    const content = insetQuad(padding, style, 'padding');
    const margin = insetQuad(border, style, 'margin');
    const width = Math.round(rect.width), height = Math.round(rect.height);
    return { content, padding, border, margin, width, height };
  }

  #handleLoad = (): void => this.reset(true);

  #serializeNode(
    node: Node,
    depth: number,
    pierce: boolean,
    parentId?: number,
  ): CDP.CDPNode {
    const isDocument = node === this.#docRoot;
    const isElement = !isDocument && node.nodeType === 1;
    const isShadowRoot = !isDocument && node.nodeType === 11;
    const nodeId = this.getNodeId(node);
    const serialized: CDP.CDPNode = {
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
    const isNestedLynx = isShadowRoot
      && (node as ShadowRoot).host.localName === 'lynx-view';
    const childNodes = getFilteredChildren(
      isDocument ? (this.lynxView.shadowRoot ?? this.lynxView) : node,
      isDocument || isNestedLynx,
    );
    serialized.childNodeCount = childNodes.length;
    if (depth !== 0) {
      const nextDepth = depth > 0 ? depth - 1 : -1;
      serialized.children = childNodes.map((child) =>
        this.#serializeNode(child, nextDepth, pierce, nodeId)
      );
    }
    if (isDocument) {
      const doc = this.lynxView.ownerDocument;
      const lynxUrl = (this.lynxView as { url?: string }).url;
      serialized.documentURL = lynxUrl
        || this.lynxView.getAttribute('url') || doc.URL;
      serialized.baseURL = doc.baseURI;
      serialized.xmlVersion = '';
      return serialized;
    }
    if (isShadowRoot) {
      return { ...serialized, shadowRootType: (node as ShadowRoot).mode };
    }
    const element = node as Element;
    const shadowRoot = (element as HTMLElement).shadowRoot;
    serialized.attributes = [...element.attributes].flatMap((
      a,
    ) => [a.name, a.value]);
    if (pierce && shadowRoot) {
      serialized.shadowRoots = [
        this.#serializeNode(shadowRoot, depth, pierce, nodeId),
      ];
    }
    if (element.localName === 'slot') {
      const assigned = (element as HTMLSlotElement).assignedNodes();
      serialized.distributedNodes = assigned.map((n) => ({
        nodeType: n.nodeType,
        nodeName: n.nodeName,
        backendNodeId: this.getNodeId(n),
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
    }
  }
}
