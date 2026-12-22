// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  CDP_INSPECTOR_STYLE_ATTRIBUTE as STYLE_ATTR,
  CDP_OVERLAY_ATTRIBUTE as OVERLAY_ATTR,
  CDPProtocolError,
} from './types.js';
import type * as T from './types.js';

type Emit = <E extends keyof T.CDPEventMap>(e: E, p: T.CDPEventMap[E]) => void;
let nextFrame = 1;
const PLUMBING = new Set(['iframe', 'link', 'style']);
const PE_CSS =
  `*:not([${OVERLAY_ATTR}]):not([${OVERLAY_ATTR}] *){pointer-events:auto!important}`;
const fail = (msg: string, code = -32000): never => {
  throw new CDPProtocolError(msg, code);
};
function quad(l: number, t: number, r: number, b: number): T.Quad {
  return [l, t, r, t, r, b, l, b];
}
function inset(b: T.Quad, cs: CSSStyleDeclaration | null, p: string): T.Quad {
  if (!cs) return [...b] as T.Quad;
  const suf = p === 'border' ? '-width' : '', k = p === 'margin' ? -1 : 1;
  const g = (d: string) =>
    (Number.parseFloat(cs.getPropertyValue(`${p}-${d}${suf}`)) || 0) * k;
  const l = b[0] + g('left'), t = b[1] + g('top');
  const r = Math.max(l, b[2] - g('right'));
  return quad(l, t, r, Math.max(t, b[5] - g('bottom')));
}
function textRect(n: Node): DOMRect {
  const r = n.ownerDocument!.createRange();
  r.selectNodeContents(n);
  return r.getBoundingClientRect();
}
const hidden = (e: Element, root: boolean) =>
  e.hasAttribute(OVERLAY_ATTR) || e.hasAttribute(STYLE_ATTR)
  || (root && PLUMBING.has(e.localName));
const children = (p: Node, root: boolean) =>
  Array.from(p.childNodes).filter((c) =>
    c.nodeType === 1
      ? !hidden(c as Element, root)
      : c.nodeType === 3
      ? (root ? (c.nodeValue ?? '').trim() !== '' : c.nodeValue !== '')
      : !root && c.nodeType === 8
  );
const pageRoot = (sr: ShadowRoot | null) =>
  sr?.querySelector('[part="page"]')
    ?? (sr && children(sr, true).find((n): n is Element => n.nodeType === 1))
    ?? null;
function inside(lv: HTMLElement, n: Node): boolean {
  const sr = lv.shadowRoot;
  if (!sr) return n !== lv && lv.contains(n);
  for (let r = n.getRootNode(); r.nodeType === 11 && 'host' in r;) {
    if (r === sr) return true;
    r = (r as ShadowRoot).host.getRootNode();
  }
  return false;
}

export class DOMDomain implements T.DOMNodeResolver {
  readonly frameId = `lynx-frame-${nextFrame++}`;
  #enabled = false;
  #pending = false;
  #nextId = 1;
  #idToNode = new Map<number, Node>();
  #nodeToId = new Map<Node, number>();
  #nodeToBackend = new WeakMap<Node, number>();
  #backendToNode = new Map<number, Node>();
  #docRoot: Node;
  #observedSR: ShadowRoot | null = null;
  #observer: MutationObserver | null = null;
  #pageEl: Element | null = null;
  #emitted: Element | null = null;

  constructor(
    readonly lynxView: HTMLElement,
    private readonly emitEvent: Emit,
    private readonly getOverlay?: () => T.OverlayController | undefined,
    private readonly onDocumentReset?: () => void,
  ) {
    this.#docRoot = lynxView.ownerDocument.createDocumentFragment();
    lynxView.addEventListener('load', this.#onLoad);
    this.#watch(1);
  }

  enable(): Record<string, never> {
    this.#enabled = true;
    this.#watch(1);
    return {};
  }
  disable(): Record<string, never> {
    this.#enabled = false;
    this.#reset(false);
    this.getOverlay?.()?.hideHighlight();
    return {};
  }
  getBoxModel(p: T.GetBoxModelParams): T.GetBoxModelResult {
    return { model: this.computeBoxModel(this.resolveNode(p)) };
  }
  getBackendNodeId(n: Node): number {
    return this.#assign(n, this.#nodeToBackend, this.#backendToNode);
  }
  resolveElement(p: { nodeId?: number; backendNodeId?: number }): Element {
    const n = this.resolveNode(p);
    return n.nodeType === 1 ? (n as Element) : fail('Node is not an Element');
  }
  resolveNode(p: { nodeId?: number; backendNodeId?: number }): Node {
    const id = p.nodeId ?? p.backendNodeId
      ?? fail('Missing nodeId or backendNodeId', -32602);
    const map = p.nodeId !== undefined ? this.#idToNode : this.#backendToNode;
    return map.get(id) ?? fail('Could not find node with given id');
  }
  getDocument(p?: T.GetDocumentParams): T.GetDocumentResult {
    const depth = p?.depth ?? 1;
    if (!Number.isInteger(depth) || depth < -1) fail('Invalid depth', -32602);
    this.#watch(1);
    return { root: this.#serialize(this.#docRoot, depth, Boolean(p?.pierce)) };
  }
  getNodeForLocation(
    p: T.GetNodeForLocationParams,
  ): T.GetNodeForLocationResult {
    if (!Number.isFinite(p?.x) || !Number.isFinite(p?.y)) {
      fail('Invalid location coordinates', -32602);
    }
    const { x, y } = p, pe = Boolean(p.ignorePointerEventsNone);
    const root = this.lynxView.shadowRoot ?? this.lynxView.ownerDocument;
    let hit = this.#hit(root, x, y, pe)
      ?? fail('Could not find node at given location');
    if (p.includeUserAgentShadowDOM) {
      for (let sr = (hit as HTMLElement).shadowRoot; sr;) {
        const inner = this.#hit(sr, x, y, pe);
        if (!inner || inner === hit) break;
        sr = ((hit = inner) as HTMLElement).shadowRoot;
      }
    }
    const b = this.getBackendNodeId(hit);
    const n = this.#assign(hit, this.#nodeToId, this.#idToNode);
    return { backendNodeId: b, frameId: this.frameId, nodeId: n };
  }
  computeBoxModel(node: Node): T.BoxModel {
    const cs = node.nodeType === 1 ? getComputedStyle(node as Element) : null;
    if ((node.nodeType !== 3 && !cs) || cs?.display === 'none') {
      fail('Could not compute box model.');
    }
    let r = cs ? (node as Element).getBoundingClientRect() : textRect(node);
    if (cs?.display === 'contents' && !r.width && !r.height) r = textRect(node);
    const border = quad(r.left, r.top, r.right, r.bottom);
    const padding = inset(border, cs, 'border');
    const content = inset(padding, cs, 'padding'),
      margin = inset(border, cs, 'margin');
    const width = Math.round(r.width), height = Math.round(r.height);
    return { content, padding, border, margin, width, height };
  }
  dispose(): void {
    this.#enabled = this.#pending = false;
    this.lynxView.removeEventListener('load', this.#onLoad);
    this.#observer?.disconnect();
    this.#observer = this.#observedSR = null;
    this.#reset(false);
    this.#backendToNode.clear();
  }

  #assign(n: Node, toId: WeakMap<Node, number>, toNode: Map<number, Node>) {
    let id = toId.get(n);
    if (id === undefined) toId.set(n, id = this.#nextId++);
    toNode.set(id, n);
    return id;
  }
  #reset(full: boolean): void {
    this.#idToNode.clear();
    this.#nodeToId.clear();
    if (!full) return;
    this.#backendToNode.clear();
    this.#docRoot = this.lynxView.ownerDocument.createDocumentFragment();
    this.getOverlay?.()?.onDocumentUpdated();
    this.onDocumentReset?.();
  }
  #watch(init?: 1): void {
    const sr = this.lynxView.shadowRoot;
    if (sr && sr !== this.#observedSR) {
      this.#observer?.disconnect();
      this.#observedSR = sr;
      this.#observer = new MutationObserver(() => this.#sync(false));
      this.#observer.observe(sr, { childList: true });
    }
    if (init) this.#pageEl ??= pageRoot(sr);
  }
  #onLoad = (): void => this.#sync(true);
  #sync(load: boolean): void {
    if (load) this.#watch();
    if (load) this.#observer?.takeRecords();
    const prev = this.#pageEl, next = pageRoot(this.lynxView.shadowRoot);
    if (load && next && next === this.#emitted) {
      this.#emitted = null;
      this.#pending = false;
      return;
    }
    if (!load && next === prev) return;
    const down = !load && Boolean(prev) && !next;
    const notify = this.#pending || this.#idToNode.size > 0 || Boolean(prev)
      || (load && Boolean(next));
    this.#pageEl = next;
    this.#pending = down;
    this.#emitted = !load && !down && notify ? next : null;
    if (down || notify) this.#reset(true);
    if (!down && notify && this.#enabled) {
      this.emitEvent('DOM.documentUpdated', {});
    } else if (down && !this.lynxView.isConnected) {
      queueMicrotask(() => {
        if (this.#pending && !this.lynxView.isConnected) {
          this.#pending = false;
          if (this.#enabled) this.emitEvent('DOM.documentUpdated', {});
        }
      });
    }
  }
  #serialize(n: Node, depth: number, pierce: boolean, pid?: number): T.CDPNode {
    const lv = this.lynxView, isDoc = n === this.#docRoot;
    const isEl = !isDoc && n.nodeType === 1, isSR = !isDoc && n.nodeType === 11;
    const nodeId = this.#assign(n, this.#nodeToId, this.#idToNode);
    const out: T.CDPNode = {
      nodeId,
      ...(pid !== undefined && { parentId: pid }),
      backendNodeId: this.getBackendNodeId(n),
      nodeType: isDoc ? 9 : n.nodeType,
      nodeName: isDoc ? '#document' : n.nodeName,
      localName: isEl ? (n as Element).localName : '',
      nodeValue: isEl || isSR || isDoc ? '' : (n.nodeValue ?? ''),
    };
    if (!isDoc && !isEl && !isSR) return out;
    const isLynxSR = isSR && (n as ShadowRoot).host.localName === 'lynx-view';
    const kids = children(isDoc ? (lv.shadowRoot ?? lv) : n, isDoc || isLynxSR);
    const sub = (c: Node, d: number) => this.#serialize(c, d, pierce, nodeId);
    const next = depth > 0 ? depth - 1 : -1;
    out.childNodeCount = kids.length;
    if (depth !== 0) out.children = kids.map((c) => sub(c, next));
    if (isDoc) {
      const d = lv.ownerDocument, url = (lv as { url?: string }).url;
      out.documentURL = url || lv.getAttribute('url') || d.URL;
      out.baseURL = d.baseURI;
      out.xmlVersion = '';
      return out;
    }
    if (isSR) return { ...out, shadowRootType: (n as ShadowRoot).mode };
    const el = n as Element, sr = (el as HTMLElement).shadowRoot;
    out.attributes = [...el.attributes].flatMap((a) => [a.name, a.value]);
    if (pierce && sr) out.shadowRoots = [sub(sr, depth)];
    if (el.localName === 'slot') {
      const nodes = (el as HTMLSlotElement).assignedNodes();
      out.distributedNodes = nodes.map((a) => ({
        nodeType: a.nodeType,
        nodeName: a.nodeName,
        backendNodeId: this.getBackendNodeId(a),
      }));
    }
    return out;
  }
  #hit(root: Document | ShadowRoot, x: number, y: number, pe: boolean) {
    let s: HTMLStyleElement | undefined;
    if (pe) {
      s = this.lynxView.ownerDocument.createElement('style');
      s.setAttribute(STYLE_ATTR, 'true');
      s.textContent = PE_CSS;
      (root.nodeType === 9 ? (root as Document).head : root).appendChild(s);
    }
    try {
      const lv = this.lynxView, isSR = root === lv.shadowRoot;
      return root.elementsFromPoint(x, y).find((el) =>
        el !== lv && !el.closest(`[${OVERLAY_ATTR}]`)
        && !hidden(el, isSR && el.parentNode === root)
        && (root.nodeType !== 11 || root.contains(el)) && inside(lv, el)
      ) ?? null;
    } finally {
      s?.remove();
      if (s) this.#observer?.takeRecords();
    }
  }
}
