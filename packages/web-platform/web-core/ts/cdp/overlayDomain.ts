// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { CDP_OVERLAY_ATTRIBUTE, CDPProtocolError } from './types.js';
import type {
  BoxModel,
  DOMNodeResolver,
  HighlightConfig,
  HighlightNodeParams,
  OverlayController,
  Quad,
  RGBA,
} from './types.js';

function quadToPath(quad: Quad): string {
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

function renderLayerPath(
  layer: string,
  color: RGBA | undefined,
  outer: Quad,
  inner?: Quad,
): string {
  if (!color || (color.a ?? 1) <= 0) return '';
  const path = inner
    ? `${quadToPath(outer)} ${quadToPath(inner)}`
    : quadToPath(outer);
  const fill = `rgba(${color.r}, ${color.g}, ${color.b}, ${color.a ?? 1})`;
  const fillRule = inner ? ' fill-rule="evenodd"' : '';
  return `<path data-lynx-cdp-layer="${layer}" d="${path}" fill="${fill}"${fillRule}/>`;
}

function formatSelector(node: Node): string {
  if (node.nodeType !== 1) return node.nodeType === 3 ? '#text' : node.nodeName;
  const element = node as Element;
  const classes = Array.from(element.classList)
    .slice(0, 3)
    .map((name) => `.${name}`)
    .join('');
  return `${element.localName}${element.id ? `#${element.id}` : ''}${classes}`;
}

export class OverlayDomain implements OverlayController {
  #active: { node: Node; config: HighlightConfig } | null = null;
  #container: HTMLDivElement | null = null;
  #svg: SVGSVGElement | null = null;
  #rafId: number | null = null;
  #abortController: AbortController | null = null;
  #resizeObserver: ResizeObserver | null = null;
  #mutationObserver: MutationObserver | null = null;

  constructor(private readonly dom: DOMNodeResolver) {}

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

  highlightNode(params: HighlightNodeParams): Record<string, never> {
    if (
      !params?.highlightConfig || typeof params.highlightConfig !== 'object'
    ) {
      throw new CDPProtocolError('Missing highlightConfig', -32602);
    }
    const searchRoot = this.dom.lynxView.shadowRoot ?? this.dom.lynxView;
    let node: Node | null;
    if (params.nodeId !== undefined || params.backendNodeId !== undefined) {
      node = this.dom.resolveNode(params);
    } else if (typeof params.selector === 'string' && params.selector) {
      node = searchRoot.querySelector(params.selector);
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
    this.#active = { node, config: params.highlightConfig };
    const doc = this.dom.lynxView.ownerDocument;
    if (!this.#container) {
      const container = doc.createElement('div');
      container.setAttribute(CDP_OVERLAY_ATTRIBUTE, 'true');
      container.style.cssText =
        'position:fixed;left:0;top:0;width:0;height:0;pointer-events:none;z-index:2147483647;overflow:visible;';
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

  hideHighlight(): Record<string, never> {
    this.#stopTracking();
    this.#container?.remove();
    this.#container = null;
    this.#svg = null;
    this.#active = null;
    return {};
  }

  #render(): void {
    const active = this.#active;
    const container = this.#container;
    const svg = this.#svg;
    if (!active || !container || !svg) return;
    let model: BoxModel;
    try {
      if (!active.node.isConnected) throw new Error('Detached');
      model = this.dom.computeBoxModel(active.node);
    } catch {
      svg.textContent = '';
      return;
    }
    const viewport = this.dom.getContentViewport();
    container.style.left = `${viewport.left}px`;
    container.style.top = `${viewport.top}px`;
    container.style.width = `${viewport.width}px`;
    container.style.height = `${viewport.height}px`;

    const { config } = active;
    let markup = renderLayerPath(
      'margin',
      config.marginColor,
      model.margin,
      model.border,
    )
      + renderLayerPath(
        'border',
        config.borderColor,
        model.border,
        model.padding,
      )
      + renderLayerPath(
        'padding',
        config.paddingColor,
        model.padding,
        model.content,
      )
      + renderLayerPath('content', config.contentColor, model.content);

    if (config.showInfo) {
      const selector = formatSelector(active.node);
      const border = model.border;
      const formatDim = (value: number) =>
        String(Math.round(value * 100) / 100);
      const dimensions = `${formatDim(border[2] - border[0])} × ${
        formatDim(border[5] - border[1])
      }`;
      const tooltipWidth = Math.max(
        80,
        Math.ceil((selector.length + 3 + dimensions.length) * 7.2) + 16,
      );
      const tooltipHeight = 24;
      const viewportWidth = viewport.width || 1024;
      const viewportHeight = viewport.height || 768;
      let y = border[1] - tooltipHeight - 8;
      if (y < 4) {
        y = border[5] + 8 + tooltipHeight > viewportHeight - 4
          ? Math.max(4, border[1] + 4)
          : border[5] + 8;
      }
      const x = Math.min(
        Math.max(4, border[0]),
        Math.max(4, viewportWidth - tooltipWidth - 4),
      );
      markup +=
        `<g data-lynx-cdp-tooltip="true" transform="translate(${x}, ${y})">`
        + `<rect x="0" y="0" width="${tooltipWidth}" height="${tooltipHeight}" rx="3" ry="3" fill="#202124" fill-opacity="0.92" stroke="#5f6368" stroke-width="1"/>`
        + `<text x="8" y="16" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="11" fill="#e8eaed">`
        + `<tspan fill="#f28b82" font-weight="600">${
          escapeXml(selector)
        }</tspan>`
        + `<tspan fill="#9aa0a6"> | </tspan><tspan fill="#8ab4f8">${dimensions}</tspan></text></g>`;
    }
    svg.innerHTML = markup;
  }

  #scheduleRender = (): void => {
    if (!this.#active || this.#rafId !== null) return;
    this.#rafId = requestAnimationFrame(() => {
      this.#rafId = null;
      this.#render();
    });
  };

  #startTracking(target: Node): void {
    const lynxView = this.dom.lynxView;
    const win = lynxView.ownerDocument.defaultView ?? window;
    const controller = new AbortController();
    this.#abortController = controller;
    const captureOpts = {
      capture: true,
      passive: true,
      signal: controller.signal,
    };
    win.addEventListener('scroll', this.#scheduleRender, captureOpts);
    win.addEventListener('resize', this.#scheduleRender, {
      passive: true,
      signal: controller.signal,
    });
    const shadowRoots = new Set<ShadowRoot>(
      lynxView.shadowRoot ? [lynxView.shadowRoot] : [],
    );
    for (let current: Node | null = target; current;) {
      if (current.nodeType === 1 && (current as HTMLElement).shadowRoot) {
        shadowRoots.add((current as HTMLElement).shadowRoot!);
      }
      if (current.nodeType === 11 && 'host' in current) {
        shadowRoots.add(current as ShadowRoot);
        current = (current as ShadowRoot).host;
      } else {
        current = current === lynxView ? null : current.parentNode;
      }
    }
    for (const shadowRoot of shadowRoots) {
      shadowRoot.addEventListener('scroll', this.#scheduleRender, captureOpts);
      shadowRoot.addEventListener(
        'lynxscroll',
        this.#scheduleRender,
        captureOpts,
      );
    }
    const resizeObserver = new ResizeObserver(this.#scheduleRender);
    this.#resizeObserver = resizeObserver;
    resizeObserver.observe(lynxView);
    const pageElement = lynxView.shadowRoot?.querySelector('[part="page"]');
    if (pageElement) resizeObserver.observe(pageElement);
    if (target.nodeType === 1) resizeObserver.observe(target as Element);

    const mutationObserver = new MutationObserver(this.#scheduleRender);
    this.#mutationObserver = mutationObserver;
    mutationObserver.observe(lynxView.shadowRoot ?? lynxView, {
      attributes: true,
      childList: true,
      characterData: true,
      subtree: true,
    });
  }

  #stopTracking(): void {
    if (this.#rafId !== null) {
      cancelAnimationFrame(this.#rafId);
      this.#rafId = null;
    }
    this.#abortController?.abort();
    this.#resizeObserver?.disconnect();
    this.#mutationObserver?.disconnect();
    this.#abortController = null;
    this.#resizeObserver = null;
    this.#mutationObserver = null;
  }
}
