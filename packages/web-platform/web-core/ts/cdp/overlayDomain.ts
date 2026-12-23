// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { CDP_OVERLAY_ATTRIBUTE, CDPProtocolError } from './types.js';
import type * as CDP from './types.js';

function fail(message: string, code = -32000): never {
  throw new CDPProtocolError(message, code);
}
const quadPath = (q: CDP.Quad) =>
  `M ${q[0]} ${q[1]} L ${q[2]} ${q[3]} L ${q[4]} ${q[5]} L ${q[6]} ${q[7]} Z`;
const escapeXml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function renderLayer(
  layer: string,
  color: CDP.RGBA | undefined,
  outer: CDP.Quad,
  inner?: CDP.Quad,
): string {
  if (!color || (color.a ?? 1) <= 0) return '';
  const d = inner ? `${quadPath(outer)} ${quadPath(inner)}` : quadPath(outer);
  const fill = `rgba(${color.r}, ${color.g}, ${color.b}, ${color.a ?? 1})`;
  const rule = inner ? ' fill-rule="evenodd"' : '';
  return `<path data-lynx-cdp-layer="${layer}" d="${d}" fill="${fill}"${rule}/>`;
}
function formatSelector(node: Node): string {
  if (node.nodeType !== 1) return node.nodeType === 3 ? '#text' : node.nodeName;
  const el = node as Element;
  const classes = [...el.classList].slice(0, 3).map((c) => `.${c}`).join('');
  return `${el.localName}${el.id ? `#${el.id}` : ''}${classes}`;
}
function renderTooltip(
  node: Node,
  border: CDP.Quad,
  vp: CDP.ContentViewport,
): string {
  const selector = formatSelector(node);
  const fmt = (v: number) => String(Math.round(v * 100) / 100);
  const dims = `${fmt(border[2] - border[0])} × ${fmt(border[5] - border[1])}`;
  const width = Math.max(
    80,
    Math.ceil((selector.length + 3 + dims.length) * 7.2) + 16,
  );
  const height = 24, vpW = vp.width || 1024, vpH = vp.height || 768;
  let y = border[1] - height - 8;
  if (y < 4) {
    y = border[5] + 8 + height > vpH - 4
      ? Math.max(4, border[1] + 4)
      : border[5] + 8;
  }
  const x = Math.min(Math.max(4, border[0]), Math.max(4, vpW - width - 4));
  return `<g data-lynx-cdp-tooltip="true" transform="translate(${x}, ${y})">`
    + `<rect x="0" y="0" width="${width}" height="${height}" rx="3" ry="3" fill="#202124" fill-opacity="0.92" stroke="#5f6368" stroke-width="1"/>`
    + `<text x="8" y="16" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="11" fill="#e8eaed">`
    + `<tspan fill="#f28b82" font-weight="600">${escapeXml(selector)}</tspan>`
    + `<tspan fill="#9aa0a6"> | </tspan><tspan fill="#8ab4f8">${dims}</tspan></text></g>`;
}

export class OverlayDomain implements CDP.OverlayController {
  #active: { node: Node; config: CDP.HighlightConfig } | null = null;
  #container: HTMLDivElement | null = null;
  #svg: SVGSVGElement | null = null;
  #rafId: number | null = null;
  #abort: AbortController | null = null;
  #resizeObserver: ResizeObserver | null = null;
  #mutationObserver: MutationObserver | null = null;

  constructor(private readonly dom: CDP.DOMNodeResolver) {}

  enable(): CDP.EmptyResult {
    return {};
  }
  disable(): CDP.EmptyResult {
    return this.hideHighlight();
  }
  onDocumentUpdated(): void {
    this.hideHighlight();
  }
  dispose(): void {
    this.hideHighlight();
  }

  highlightNode(
    params: CDP.CDPParams<'Overlay.highlightNode'>,
  ): CDP.EmptyResult {
    if (
      !params?.highlightConfig || typeof params.highlightConfig !== 'object'
    ) {
      fail('Missing highlightConfig', -32602);
    }
    const root = this.dom.lynxView.shadowRoot ?? this.dom.lynxView;
    const node =
      params.nodeId !== undefined || params.backendNodeId !== undefined
        ? this.dom.resolveNode(params)
        : params.selector
        ? root.querySelector(params.selector)
          ?? fail('Could not find node with given selector')
        : fail(
          'Either nodeId, backendNodeId, or selector must be specified',
          -32602,
        );
    if (!node.isConnected) {
      this.hideHighlight();
      fail('Node is detached from document');
    }
    this.#stopTracking();
    this.#active = { node, config: params.highlightConfig };
    const doc = this.dom.lynxView.ownerDocument;
    if (!this.#container) {
      const container = doc.createElement('div');
      container.setAttribute(CDP_OVERLAY_ATTRIBUTE, 'true');
      container.innerHTML =
        '<svg width="100%" height="100%" style="display:block;width:100%;height:100%;overflow:visible"></svg>';
      this.#container = container;
      this.#svg = container.firstChild as SVGSVGElement;
    }
    if (this.#container.parentNode !== doc.documentElement) {
      doc.documentElement.appendChild(this.#container);
    }
    this.#render();
    this.#startTracking(node);
    return {};
  }
  hideHighlight(): CDP.EmptyResult {
    this.#stopTracking();
    this.#container?.remove();
    this.#container = this.#svg = this.#active = null;
    return {};
  }

  #render(): void {
    const active = this.#active, container = this.#container, svg = this.#svg;
    if (!active || !container || !svg) return;
    const vp = this.dom.getContentViewport();
    container.style.cssText =
      `position:fixed;left:${vp.left}px;top:${vp.top}px;width:${vp.width}px;height:${vp.height}px;pointer-events:none;z-index:2147483647;overflow:visible;`;
    let model: CDP.BoxModel;
    try {
      if (!active.node.isConnected) throw new Error('Detached');
      model = this.dom.computeBoxModel(active.node);
    } catch {
      svg.textContent = '';
      return;
    }
    const cfg = active.config;
    svg.innerHTML =
      renderLayer('margin', cfg.marginColor, model.margin, model.border)
      + renderLayer('border', cfg.borderColor, model.border, model.padding)
      + renderLayer('padding', cfg.paddingColor, model.padding, model.content)
      + renderLayer('content', cfg.contentColor, model.content)
      + (cfg.showInfo ? renderTooltip(active.node, model.border, vp) : '');
  }

  #scheduleRender = (): void => {
    if (!this.#active || this.#rafId !== null) return;
    this.#rafId = requestAnimationFrame(() => {
      this.#rafId = null;
      this.#render();
    });
  };

  #startTracking(target: Node): void {
    const lv = this.dom.lynxView;
    const win = lv.ownerDocument.defaultView ?? window;
    const signal = (this.#abort = new AbortController()).signal;
    const cap = { capture: true, passive: true, signal };
    win.addEventListener('scroll', this.#scheduleRender, cap);
    win.addEventListener('resize', this.#scheduleRender, {
      passive: true,
      signal,
    });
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
      sr.addEventListener('scroll', this.#scheduleRender, cap);
      sr.addEventListener('lynxscroll', this.#scheduleRender, cap);
    }
    const ro =
      (this.#resizeObserver = new ResizeObserver(this.#scheduleRender));
    ro.observe(lv);
    const page = lv.shadowRoot?.querySelector('[part="page"]');
    if (page) ro.observe(page);
    if (target.nodeType === 1) ro.observe(target as Element);
    this.#mutationObserver = new MutationObserver(this.#scheduleRender);
    this.#mutationObserver.observe(lv.shadowRoot ?? lv, {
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
    this.#resizeObserver?.disconnect();
    this.#mutationObserver?.disconnect();
    this.#abort = this.#resizeObserver = this.#mutationObserver = null;
  }
}
