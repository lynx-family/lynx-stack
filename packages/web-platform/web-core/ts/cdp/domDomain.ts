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

function fail(message: string, code = -32000): never {
  throw new CDPProtocolError(message, code);
}
function createQuad(l: number, t: number, r: number, b: number): CDP.Quad {
  return [l, t, r, t, r, b, l, b];
}
function insetQuad(
  box: CDP.Quad,
  style: CSSStyleDeclaration,
  prop: 'border' | 'padding' | 'margin',
): CDP.Quad {
  const suf = prop === 'border' ? '-width' : '', k = prop === 'margin' ? -1 : 1;
  const edge = (side: string) =>
    (Number.parseFloat(style.getPropertyValue(`${prop}-${side}${suf}`)) || 0)
    * k;
  const l = box[0] + edge('left'), t = box[1] + edge('top');
  const r = Math.max(l, box[2] - edge('right'));
  return createQuad(l, t, r, Math.max(t, box[5] - edge('bottom')));
}
const isHiddenElement = (el: Element, isShadowRootChild: boolean) =>
  el.hasAttribute(CDP_OVERLAY_ATTRIBUTE)
  || el.hasAttribute(CDP_INSPECTOR_STYLE_ATTRIBUTE)
  || (isShadowRootChild && INTERNAL_PLUMBING_TAGS.has(el.localName));
const getFilteredChildren = (parent: Node, isShadowRoot: boolean) =>
  Array.from(parent.childNodes).filter((c) =>
    c.nodeType === 1
      ? !isHiddenElement(c as Element, isShadowRoot)
      : c.nodeType === 3
      ? (isShadowRoot ? (c.nodeValue ?? '').trim() !== '' : c.nodeValue !== '')
      : !isShadowRoot && c.nodeType === 8
  );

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
    return { model: this.computeBoxModel(this.resolveElement(params)) };
  }
  resolveElement(params: { nodeId?: number; backendNodeId?: number }): Element {
    const node = this.resolveNode(params);
    return node.nodeType === 1
      ? (node as Element)
      : fail('Node is not an Element');
  }
  resolveNode(params: { nodeId?: number; backendNodeId?: number }): Node {
    const { nodeId, backendNodeId } = params;
    const id = nodeId ?? backendNodeId;
    const mismatch = nodeId !== undefined && backendNodeId !== undefined
      && nodeId !== backendNodeId;
    return (!mismatch && id !== undefined ? this.#idToNode.get(id) : undefined)
      ?? fail('Could not find node with given id');
  }
  getDocument(
    params?: CDP.CDPParams<'DOM.getDocument'>,
  ): CDP.CDPResult<'DOM.getDocument'> {
    const d = params?.depth ?? 1, p = Boolean(params?.pierce);
    return { root: this.#serializeNode(this.#docRoot, d, p) };
  }
  getNodeForLocation(
    params: CDP.CDPParams<'DOM.getNodeForLocation'>,
  ): CDP.CDPResult<'DOM.getNodeForLocation'> {
    const sr = this.lynxView.shadowRoot
      ?? fail('Could not find node at given location');
    const vp = this.getContentViewport();
    const clientX = vp.left + params.x, clientY = vp.top + params.y;
    let hit = this.#hitTest(sr, clientX, clientY)
      ?? fail('Could not find node at given location');
    if (params.includeUserAgentShadowDOM) {
      for (let innerSR = (hit as HTMLElement).shadowRoot; innerSR;) {
        const inner = this.#hitTest(innerSR, clientX, clientY);
        if (!inner || inner === hit) break;
        innerSR = ((hit = inner) as HTMLElement).shadowRoot;
      }
    }
    const nodeId = this.getNodeId(hit);
    return { backendNodeId: nodeId, frameId: this.frameId, nodeId };
  }
  computeBoxModel(element: Element): CDP.BoxModel {
    const style = getComputedStyle(element);
    if (style.display === 'none') fail('Could not compute box model.');
    const r = element.getBoundingClientRect(), vp = this.getContentViewport();
    const border = createQuad(
      r.left - vp.left,
      r.top - vp.top,
      r.right - vp.left,
      r.bottom - vp.top,
    );
    const padding = insetQuad(border, style, 'border');
    const content = insetQuad(padding, style, 'padding'),
      margin = insetQuad(border, style, 'margin');
    const width = Math.round(r.width), height = Math.round(r.height);
    return { content, padding, border, margin, width, height };
  }

  #handleLoad = (): void => this.reset(true);
  #serializeNode(
    node: Node,
    depth: number,
    pierce: boolean,
    parentId?: number,
  ): CDP.CDPNode {
    const isDoc = node === this.#docRoot;
    const isEl = !isDoc && node.nodeType === 1;
    const isSR = !isDoc && node.nodeType === 11;
    const nodeId = this.getNodeId(node);
    const out: CDP.CDPNode = {
      nodeId,
      ...(parentId !== undefined && { parentId }),
      backendNodeId: nodeId,
      nodeType: isDoc ? 9 : node.nodeType,
      nodeName: isDoc ? '#document' : node.nodeName,
      localName: isEl ? (node as Element).localName : '',
      nodeValue: isEl || isSR || isDoc ? '' : (node.nodeValue ?? ''),
    };
    if (!isDoc && !isEl && !isSR) return out;
    const sr = this.lynxView.shadowRoot;
    const kids = isDoc
      ? (sr ? getFilteredChildren(sr, true) : [])
      : getFilteredChildren(node, false);
    const sub = (c: Node, d: number) =>
      this.#serializeNode(c, d, pierce, nodeId);
    const nextDepth = depth > 0 ? depth - 1 : -1;
    out.childNodeCount = kids.length;
    if (depth !== 0) out.children = kids.map((c) => sub(c, nextDepth));
    if (isDoc) {
      const doc = this.lynxView.ownerDocument;
      const url = (this.lynxView as { url?: string }).url;
      out.documentURL = url || this.lynxView.getAttribute('url') || doc.URL;
      out.baseURL = doc.baseURI;
      out.xmlVersion = '';
      return out;
    }
    if (isSR) return { ...out, shadowRootType: (node as ShadowRoot).mode };
    const el = node as Element, elSR = (el as HTMLElement).shadowRoot;
    out.attributes = [...el.attributes].flatMap((a) => [a.name, a.value]);
    if (pierce && elSR) out.shadowRoots = [sub(elSR, depth)];
    if (el.localName === 'slot') {
      out.distributedNodes = (el as HTMLSlotElement).assignedNodes().map(
        (n) => ({
          nodeType: n.nodeType,
          nodeName: n.nodeName,
          backendNodeId: this.getNodeId(n),
        }),
      );
    }
    return out;
  }
  #hitTest(root: ShadowRoot, clientX: number, clientY: number): Element | null {
    const isLynxShadow = root === this.lynxView.shadowRoot;
    return root.elementsFromPoint(clientX, clientY).find((el) =>
      root.contains(el)
      && !isHiddenElement(el, isLynxShadow && el.parentNode === root)
    ) ?? null;
  }
}
