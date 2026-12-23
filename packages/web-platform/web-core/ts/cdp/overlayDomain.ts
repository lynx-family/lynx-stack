// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { CDP_OVERLAY_ATTRIBUTE, CDPProtocolError } from './types.js';
import type * as CDP from './types.js';

function quadToPath(quad: CDP.Quad): string {
  return `M ${quad[0]} ${quad[1]} L ${quad[2]} ${quad[3]} L ${quad[4]} ${
    quad[5]
  } L ${quad[6]} ${quad[7]} Z`;
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function renderLayer(
  layer: string,
  color: CDP.RGBA | undefined,
  outer: CDP.Quad,
  inner?: CDP.Quad,
): string {
  if (!color || (color.a ?? 1) <= 0) return '';
  const path = inner
    ? `${quadToPath(outer)} ${quadToPath(inner)}`
    : quadToPath(outer);
  const fill = `rgba(${color.r}, ${color.g}, ${color.b}, ${color.a ?? 1})`;
  const fillRule = inner ? ' fill-rule="evenodd"' : '';
  return `<path data-lynx-cdp-layer="${layer}" d="${path}" fill="${fill}"${fillRule}/>`;
}

function formatSelector(element: Element): string {
  const classes = [...element.classList]
    .slice(0, 3)
    .map((className) => `.${className}`)
    .join('');
  return `${element.localName}${element.id ? `#${element.id}` : ''}${classes}`;
}

function renderTooltip(
  element: Element,
  border: CDP.Quad,
  viewport: CDP.ContentViewport,
): string {
  const selector = formatSelector(element);
  const formatDimension = (value: number) =>
    String(Math.round(value * 100) / 100);
  const dimensions = `${formatDimension(border[2] - border[0])} × ${
    formatDimension(border[5] - border[1])
  }`;
  const tooltipWidth = Math.max(
    80,
    Math.ceil((selector.length + 3 + dimensions.length) * 7.2) + 16,
  );
  const tooltipHeight = 24;

  let y = border[1] - tooltipHeight - 8;
  if (y < 4) {
    const belowY = border[5] + 8;
    const overflowsBottom = viewport.height > 0
      && belowY + tooltipHeight > viewport.height - 4;
    y = overflowsBottom ? Math.max(4, border[1] + 4) : belowY;
  }
  const x = Math.min(
    Math.max(4, border[0]),
    Math.max(4, viewport.width - tooltipWidth - 4),
  );

  return (
    `<g data-lynx-cdp-tooltip="true" transform="translate(${x}, ${y})">`
    + `<rect x="0" y="0" width="${tooltipWidth}" height="${tooltipHeight}" rx="3" ry="3" fill="#202124" fill-opacity="0.92" stroke="#5f6368" stroke-width="1"/>`
    + `<text x="8" y="16" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="11" fill="#e8eaed">`
    + `<tspan fill="#f28b82" font-weight="600">${escapeXml(selector)}</tspan>`
    + `<tspan fill="#9aa0a6"> | </tspan><tspan fill="#8ab4f8">${dimensions}</tspan></text></g>`
  );
}

export class OverlayDomain {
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

  dispose(): void {
    this.hideHighlight();
  }

  highlightNode(
    params: CDP.CDPParams<'Overlay.highlightNode'>,
  ): CDP.EmptyResult {
    const element = this.dom.resolveElement(params);
    if (!element.isConnected) {
      this.hideHighlight();
      throw new CDPProtocolError('Node is detached from document', -32000);
    }

    if (this.#rafId !== null) {
      cancelAnimationFrame(this.#rafId);
      this.#rafId = null;
    }

    this.#active = { element, config: params.highlightConfig };
    if (!this.#container) {
      const container = document.createElement('div');
      container.setAttribute(CDP_OVERLAY_ATTRIBUTE, 'true');
      container.innerHTML =
        '<svg width="100%" height="100%" style="display:block;width:100%;height:100%;overflow:visible"></svg>';
      document.documentElement.appendChild(container);
      this.#container = container;
      this.#svg = container.firstChild as SVGSVGElement;
    }

    this.#render(true);
    this.#rafId = requestAnimationFrame(this.#tick);
    return {};
  }

  hideHighlight(): CDP.EmptyResult {
    if (this.#rafId !== null) {
      cancelAnimationFrame(this.#rafId);
      this.#rafId = null;
    }
    this.#lastKey = '';
    this.#container?.remove();
    this.#container = null;
    this.#svg = null;
    this.#active = null;
    return {};
  }

  #tick = (): void => {
    if (!this.#active) return;
    this.#render(false);
    this.#rafId = requestAnimationFrame(this.#tick);
  };

  #render(force: boolean): void {
    const active = this.#active;
    const container = this.#container;
    const svg = this.#svg;
    if (!active || !container || !svg) return;

    if (!active.element.isConnected) {
      svg.textContent = '';
      this.#lastKey = '';
      return;
    }

    const viewport = this.dom.getContentViewport();
    const rect = active.element.getBoundingClientRect();
    const key =
      `${viewport.left},${viewport.top},${viewport.width},${viewport.height},${rect.left},${rect.top},${rect.width},${rect.height}`;
    if (!force && key === this.#lastKey) return;
    this.#lastKey = key;

    container.style.cssText =
      `position:fixed;left:${viewport.left}px;top:${viewport.top}px;width:${viewport.width}px;height:${viewport.height}px;pointer-events:none;z-index:2147483647;overflow:visible;`;

    let model: CDP.BoxModel;
    try {
      model = this.dom.computeBoxModel(active.element);
    } catch {
      svg.textContent = '';
      return;
    }

    const { config } = active;
    svg.innerHTML =
      renderLayer('margin', config.marginColor, model.margin, model.border)
      + renderLayer('border', config.borderColor, model.border, model.padding)
      + renderLayer(
        'padding',
        config.paddingColor,
        model.padding,
        model.content,
      )
      + renderLayer('content', config.contentColor, model.content)
      + (config.showInfo
        ? renderTooltip(active.element, model.border, viewport)
        : '');
  }
}
