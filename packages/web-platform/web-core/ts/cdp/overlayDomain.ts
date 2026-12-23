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
function formatSelector(el: Element): string {
  const classes = [...el.classList].slice(0, 3).map((c) => `.${c}`).join('');
  return `${el.localName}${el.id ? `#${el.id}` : ''}${classes}`;
}
function renderTooltip(
  el: Element,
  border: CDP.Quad,
  vp: CDP.ContentViewport,
): string {
  const selector = formatSelector(el);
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
  #active: { element: Element; config: CDP.HighlightConfig } | null = null;
  #container: HTMLDivElement | null = null;
  #svg: SVGSVGElement | null = null;
  #rafId: number | null = null;
  #lastKey = '';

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
    const element = this.dom.resolveElement(params);
    if (!element.isConnected) {
      this.hideHighlight();
      fail('Node is detached from document');
    }
    if (this.#rafId !== null) cancelAnimationFrame(this.#rafId);
    this.#rafId = null;
    this.#active = { element, config: params.highlightConfig };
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
    this.#render(true);
    this.#rafId = requestAnimationFrame(this.#tick);
    return {};
  }

  hideHighlight(): CDP.EmptyResult {
    if (this.#rafId !== null) cancelAnimationFrame(this.#rafId);
    this.#rafId = null;
    this.#lastKey = '';
    this.#container?.remove();
    this.#container = this.#svg = this.#active = null;
    return {};
  }

  #tick = (): void => {
    if (!this.#active) return;
    this.#render(false);
    this.#rafId = requestAnimationFrame(this.#tick);
  };

  #render(force: boolean): void {
    const active = this.#active, container = this.#container, svg = this.#svg;
    if (!active || !container || !svg) return;
    if (!active.element.isConnected) {
      svg.textContent = '';
      this.#lastKey = '';
      return;
    }
    const vp = this.dom.getContentViewport();
    const r = active.element.getBoundingClientRect();
    const key =
      `${vp.left},${vp.top},${vp.width},${vp.height},${r.left},${r.top},${r.width},${r.height}`;
    if (!force && key === this.#lastKey) return;
    this.#lastKey = key;
    container.style.cssText =
      `position:fixed;left:${vp.left}px;top:${vp.top}px;width:${vp.width}px;height:${vp.height}px;pointer-events:none;z-index:2147483647;overflow:visible;`;
    let model: CDP.BoxModel;
    try {
      model = this.dom.computeBoxModel(active.element);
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
      + (cfg.showInfo ? renderTooltip(active.element, model.border, vp) : '');
  }
}
