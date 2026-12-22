// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { CDP_OVERLAY_ATTRIBUTE, CDPProtocolError } from './types.js';
import type * as T from './types.js';

const qPath = (q: T.Quad) =>
  `M ${q[0]} ${q[1]} L ${q[2]} ${q[3]} L ${q[4]} ${q[5]} L ${q[6]} ${q[7]} Z`;
const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const layer = (k: string, c: T.RGBA | undefined, a: T.Quad, b?: T.Quad) =>
  c && (c.a ?? 1) > 0
    ? `<path data-lynx-cdp-layer="${k}" d="${qPath(a)}${
      b ? ` ${qPath(b)}` : ''
    }" fill="rgba(${c.r}, ${c.g}, ${c.b}, ${c.a ?? 1})"${
      b ? ' fill-rule="evenodd"' : ''
    }/>`
    : '';

function formatSelector(node: Node): string {
  if (node.nodeType !== 1) return node.nodeType === 3 ? '#text' : node.nodeName;
  const el = node as Element;
  const cls = Array.from(el.classList).slice(0, 3).map((c) => `.${c}`).join('');
  return `${el.localName}${el.id ? `#${el.id}` : ''}${cls}`;
}

export class OverlayDomain implements T.OverlayController {
  #active: { node: Node; config: T.HighlightConfig } | null = null;
  #container: HTMLDivElement | null = null;
  #svg: SVGSVGElement | null = null;
  #rafId: number | null = null;
  #abort: AbortController | null = null;
  #ro: ResizeObserver | null = null;
  #mo: MutationObserver | null = null;

  constructor(private readonly dom: T.DOMNodeResolver) {}

  enable(): Record<string, never> {
    return {};
  }
  disable(): Record<string, never> {
    return this.hideHighlight();
  }
  onDocumentUpdated(): void {
    this.hideHighlight();
  }
  dispose(): void {
    this.hideHighlight();
  }

  highlightNode(p: T.HighlightNodeParams): Record<string, never> {
    if (!p?.highlightConfig || typeof p.highlightConfig !== 'object') {
      throw new CDPProtocolError('Missing highlightConfig', -32602);
    }
    const root = this.dom.lynxView.shadowRoot ?? this.dom.lynxView;
    let node: Node | null;
    if (p.nodeId !== undefined || p.backendNodeId !== undefined) {
      node = this.dom.resolveNode(p);
    } else if (typeof p.selector === 'string' && p.selector) {
      node = root.querySelector(p.selector);
      if (!node) {
        throw new CDPProtocolError('Could not find node with given selector');
      }
    } else {
      throw new CDPProtocolError(
        'Either nodeId, backendNodeId, or selector must be specified',
        -32602,
      );
    }
    if (!node.isConnected) {
      this.hideHighlight();
      throw new CDPProtocolError('Node is detached from document');
    }
    this.#stopTracking();
    this.#active = { node, config: p.highlightConfig };
    const doc = this.dom.lynxView.ownerDocument;
    if (!this.#container) {
      const div = doc.createElement('div');
      div.setAttribute(CDP_OVERLAY_ATTRIBUTE, 'true');
      div.style.cssText =
        'position:fixed;top:0;left:0;width:100vw;height:100vh;pointer-events:none;z-index:2147483647;overflow:visible;';
      div.innerHTML =
        '<svg width="100%" height="100%" style="display:block;width:100%;height:100%;overflow:visible"></svg>';
      this.#container = div;
      this.#svg = div.firstChild as SVGSVGElement;
    }
    if (this.#container.parentNode !== doc.documentElement) {
      doc.documentElement.appendChild(this.#container);
    }
    this.#render();
    this.#startTracking(node);
    return {};
  }

  hideHighlight(): Record<string, never> {
    this.#stopTracking();
    this.#container?.remove();
    this.#container = this.#svg = this.#active = null;
    return {};
  }

  #render(): void {
    const active = this.#active, svg = this.#svg;
    if (!active || !svg) return;
    let m: T.BoxModel;
    try {
      if (!active.node.isConnected) throw 0;
      m = this.dom.computeBoxModel(active.node);
    } catch {
      svg.textContent = '';
      return;
    }
    const { config: c } = active;
    let html = layer('margin', c.marginColor, m.margin, m.border)
      + layer('border', c.borderColor, m.border, m.padding)
      + layer('padding', c.paddingColor, m.padding, m.content)
      + layer('content', c.contentColor, m.content);
    if (c.showInfo) {
      const sel = formatSelector(active.node), b = m.border;
      const fmt = (n: number) => String(Math.round(n * 100) / 100);
      const dims = `${fmt(b[2] - b[0])} × ${fmt(b[5] - b[1])}`;
      const w = Math.max(
          80,
          Math.ceil((sel.length + 3 + dims.length) * 7.2) + 16,
        ),
        h = 24;
      const win = this.dom.lynxView.ownerDocument.defaultView ?? window;
      let y = b[1] - h - 8;
      if (y < 4) {
        y = b[5] + 8 + h > (win.innerHeight || 768) - 4
          ? Math.max(4, b[1] + 4)
          : b[5] + 8;
      }
      const x = Math.min(
        Math.max(4, b[0]),
        Math.max(4, (win.innerWidth || 1024) - w - 4),
      );
      html +=
        `<g data-lynx-cdp-tooltip="true" transform="translate(${x}, ${y})">`
        + `<rect x="0" y="0" width="${w}" height="${h}" rx="3" ry="3" fill="#202124" fill-opacity="0.92" stroke="#5f6368" stroke-width="1"/>`
        + `<text x="8" y="16" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="11" fill="#e8eaed">`
        + `<tspan fill="#f28b82" font-weight="600">${esc(sel)}</tspan>`
        + `<tspan fill="#9aa0a6"> | </tspan><tspan fill="#8ab4f8">${dims}</tspan></text></g>`;
    }
    svg.innerHTML = html;
  }

  #schedule = (): void => {
    if (!this.#active || this.#rafId !== null) return;
    this.#rafId = requestAnimationFrame(() => {
      this.#rafId = null;
      this.#render();
    });
  };

  #startTracking(target: Node): void {
    const lv = this.dom.lynxView, win = lv.ownerDocument.defaultView ?? window;
    const signal = (this.#abort = new AbortController()).signal;
    const cap = { capture: true, passive: true, signal };
    win.addEventListener('scroll', this.#schedule, cap);
    win.addEventListener('resize', this.#schedule, { passive: true, signal });
    const roots = new Set<ShadowRoot>(lv.shadowRoot ? [lv.shadowRoot] : []);
    for (let cur: Node | null = target; cur;) {
      if (cur.nodeType === 1 && (cur as HTMLElement).shadowRoot) {
        roots.add((cur as HTMLElement).shadowRoot!);
      }
      if (cur.nodeType === 11 && 'host' in cur) {
        roots.add(cur as ShadowRoot);
        cur = (cur as ShadowRoot).host;
      } else cur = cur === lv ? null : cur.parentNode;
    }
    for (const sr of roots) {
      sr.addEventListener('scroll', this.#schedule, cap);
      sr.addEventListener('lynxscroll', this.#schedule, cap);
    }
    const ro = (this.#ro = new ResizeObserver(this.#schedule));
    ro.observe(lv);
    const page = lv.shadowRoot?.querySelector('[part="page"]');
    if (page) ro.observe(page);
    if (target.nodeType === 1) ro.observe(target as Element);
    this.#mo = new MutationObserver(this.#schedule);
    this.#mo.observe(lv.shadowRoot ?? lv, {
      attributes: true,
      childList: true,
      characterData: true,
      subtree: true,
    });
  }

  #stopTracking(): void {
    if (this.#rafId !== null) cancelAnimationFrame(this.#rafId);
    this.#rafId = null;
    this.#abort?.abort();
    this.#ro?.disconnect();
    this.#mo?.disconnect();
    this.#abort = this.#ro = this.#mo = null;
  }
}
