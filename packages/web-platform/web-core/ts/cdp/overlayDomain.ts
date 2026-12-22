// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { CDP_OVERLAY_ATTRIBUTE, CDPProtocolError } from './types.js';
import type {
  DOMNodeResolver,
  HighlightConfig,
  HighlightNodeParams,
  OverlayController,
  Quad,
  RGBA,
} from './types.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

function rgbaToCss(color?: RGBA): string | null {
  if (!color) {
    return null;
  }
  const alpha = color.a ?? 1;
  if (alpha <= 0) {
    return null;
  }
  return `rgba(${color.r}, ${color.g}, ${color.b}, ${alpha})`;
}

function quadToPath(q: Quad): string {
  return `M ${q[0]} ${q[1]} L ${q[2]} ${q[3]} L ${q[4]} ${q[5]} L ${q[6]} ${
    q[7]
  } Z`;
}

function formatDimension(value: number): string {
  return String(Math.round(value * 100) / 100);
}

function formatNodeSelector(node: Node): string {
  if (node.nodeType === 1) {
    const el = node as Element;
    let label = el.localName || el.tagName.toLowerCase();
    if (el.id) {
      label += `#${el.id}`;
    }
    if (el.classList && el.classList.length > 0) {
      const limit = Math.min(3, el.classList.length);
      for (let i = 0; i < limit; i++) {
        const cls = el.classList[i];
        if (cls) {
          label += `.${cls}`;
        }
      }
    }
    return label;
  }
  if (node.nodeType === 3) {
    return '#text';
  }
  return node.nodeName;
}

interface ActiveHighlightTarget {
  node: Node;
  config: HighlightConfig;
}

/**
 * Implements the CDP `Overlay` domain using a fixed, pointer-events-none SVG
 * overlay with live scroll and layout tracking.
 */
export class OverlayDomain implements OverlayController {
  readonly #dom: DOMNodeResolver;

  #activeTarget: ActiveHighlightTarget | null = null;
  #overlayContainer: HTMLDivElement | null = null;
  #svgElement: SVGSVGElement | null = null;
  #rafId: number | null = null;
  #cleanups: Array<() => void> = [];

  constructor(dom: DOMNodeResolver) {
    this.#dom = dom;
  }

  enable(): Record<string, never> {
    return {};
  }

  disable(): Record<string, never> {
    this.hideHighlight();
    return {};
  }

  highlightNode(params: HighlightNodeParams): Record<string, never> {
    if (
      !params
      || !params.highlightConfig
      || typeof params.highlightConfig !== 'object'
    ) {
      throw new CDPProtocolError('Missing highlightConfig', -32602);
    }

    let targetNode: Node;
    if (params.nodeId !== undefined || params.backendNodeId !== undefined) {
      targetNode = this.#dom.resolveNode(params);
    } else if (
      typeof params.selector === 'string'
      && params.selector.length > 0
    ) {
      const searchRoot = this.#dom.lynxView.shadowRoot ?? this.#dom.lynxView;
      const found = searchRoot.querySelector(params.selector);
      if (!found) {
        throw new CDPProtocolError(
          'Could not find node with given selector',
          -32000,
        );
      }
      targetNode = found;
    } else {
      throw new CDPProtocolError(
        'Either nodeId, backendNodeId, or selector must be specified',
        -32602,
      );
    }

    if (!targetNode.isConnected) {
      this.hideHighlight();
      throw new CDPProtocolError('Node is detached from document', -32000);
    }

    this.#cancelPendingFrame();
    this.#teardownTracking();

    this.#activeTarget = {
      node: targetNode,
      config: params.highlightConfig,
    };

    this.#ensureOverlayElements();
    this.#renderHighlight();
    this.#setupTracking(targetNode);

    return {};
  }

  hideHighlight(): Record<string, never> {
    this.#cancelPendingFrame();
    this.#teardownTracking();
    if (this.#overlayContainer) {
      this.#overlayContainer.remove();
      this.#overlayContainer = null;
    }
    this.#svgElement = null;
    this.#activeTarget = null;
    return {};
  }

  onDocumentUpdated(): void {
    this.hideHighlight();
  }

  dispose(): void {
    this.hideHighlight();
  }

  #ensureOverlayElements(): void {
    const doc = this.#dom.lynxView.ownerDocument;
    if (!this.#overlayContainer || !this.#svgElement) {
      const container = doc.createElement('div');
      container.setAttribute(CDP_OVERLAY_ATTRIBUTE, 'true');
      container.style.cssText =
        'position:fixed;top:0;left:0;width:100vw;height:100vh;pointer-events:none;z-index:2147483647;overflow:visible;';

      const svg = doc.createElementNS(SVG_NS, 'svg');
      svg.setAttribute('width', '100%');
      svg.setAttribute('height', '100%');
      svg.style.cssText =
        'display:block;width:100%;height:100%;overflow:visible;';

      container.appendChild(svg);
      this.#overlayContainer = container;
      this.#svgElement = svg;
    }

    const host = doc.documentElement ?? doc.body;
    if (host && this.#overlayContainer.parentNode !== host) {
      host.appendChild(this.#overlayContainer);
    }
  }

  #clearSvgChildren(): void {
    const svg = this.#svgElement;
    if (!svg) {
      return;
    }
    while (svg.firstChild) {
      svg.removeChild(svg.firstChild);
    }
  }

  #renderHighlight(): void {
    const target = this.#activeTarget;
    const svg = this.#svgElement;
    if (!target || !svg) {
      return;
    }

    this.#clearSvgChildren();

    if (!target.node.isConnected) {
      return;
    }

    let model;
    try {
      model = this.#dom.computeBoxModel(target.node);
    } catch {
      // Node may have become hidden (e.g. display: none) or detached.
      return;
    }

    const doc = this.#dom.lynxView.ownerDocument;
    const { config } = target;

    const appendPath = (
      layer: string,
      d: string,
      fill: string,
      evenOdd: boolean,
    ): void => {
      const path = doc.createElementNS(SVG_NS, 'path');
      path.setAttribute('data-lynx-cdp-layer', layer);
      path.setAttribute('d', d);
      path.setAttribute('fill', fill);
      if (evenOdd) {
        path.setAttribute('fill-rule', 'evenodd');
      }
      svg.appendChild(path);
    };

    const marginFill = rgbaToCss(config.marginColor);
    if (marginFill) {
      appendPath(
        'margin',
        `${quadToPath(model.margin)} ${quadToPath(model.border)}`,
        marginFill,
        true,
      );
    }

    const borderFill = rgbaToCss(config.borderColor);
    if (borderFill) {
      appendPath(
        'border',
        `${quadToPath(model.border)} ${quadToPath(model.padding)}`,
        borderFill,
        true,
      );
    }

    const paddingFill = rgbaToCss(config.paddingColor);
    if (paddingFill) {
      appendPath(
        'padding',
        `${quadToPath(model.padding)} ${quadToPath(model.content)}`,
        paddingFill,
        true,
      );
    }

    const contentFill = rgbaToCss(config.contentColor);
    if (contentFill) {
      appendPath('content', quadToPath(model.content), contentFill, false);
    }

    if (config.showInfo) {
      const selectorText = formatNodeSelector(target.node);
      const borderWidth = model.border[2] - model.border[0];
      const borderHeight = model.border[5] - model.border[1];
      const dimText = `${formatDimension(borderWidth)} × ${
        formatDimension(borderHeight)
      }`;

      const totalChars = selectorText.length + 3 + dimText.length;
      const tooltipWidth = Math.max(80, Math.ceil(totalChars * 7.2) + 16);
      const tooltipHeight = 24;

      const win = doc.defaultView;
      const viewportWidth = win && win.innerWidth > 0 ? win.innerWidth : 1024;
      const viewportHeight = win && win.innerHeight > 0 ? win.innerHeight : 768;

      let y = model.border[1] - tooltipHeight - 8;
      if (y < 4) {
        y = model.border[5] + 8;
        if (y + tooltipHeight > viewportHeight - 4) {
          y = Math.max(4, model.border[1] + 4);
        }
      }

      const maxX = Math.max(4, viewportWidth - tooltipWidth - 4);
      const x = Math.min(Math.max(4, model.border[0]), maxX);

      const group = doc.createElementNS(SVG_NS, 'g');
      group.setAttribute('data-lynx-cdp-tooltip', 'true');
      group.setAttribute('transform', `translate(${x}, ${y})`);

      const bg = doc.createElementNS(SVG_NS, 'rect');
      bg.setAttribute('x', '0');
      bg.setAttribute('y', '0');
      bg.setAttribute('width', String(tooltipWidth));
      bg.setAttribute('height', String(tooltipHeight));
      bg.setAttribute('rx', '3');
      bg.setAttribute('ry', '3');
      bg.setAttribute('fill', '#202124');
      bg.setAttribute('fill-opacity', '0.92');
      bg.setAttribute('stroke', '#5f6368');
      bg.setAttribute('stroke-width', '1');
      group.appendChild(bg);

      const text = doc.createElementNS(SVG_NS, 'text');
      text.setAttribute('x', '8');
      text.setAttribute('y', '16');
      text.setAttribute(
        'font-family',
        'ui-monospace, SFMono-Regular, Menlo, monospace',
      );
      text.setAttribute('font-size', '11');
      text.setAttribute('fill', '#e8eaed');

      const selectorSpan = doc.createElementNS(SVG_NS, 'tspan');
      selectorSpan.setAttribute('fill', '#f28b82');
      selectorSpan.setAttribute('font-weight', '600');
      selectorSpan.textContent = selectorText;
      text.appendChild(selectorSpan);

      const separatorSpan = doc.createElementNS(SVG_NS, 'tspan');
      separatorSpan.setAttribute('fill', '#9aa0a6');
      separatorSpan.textContent = ' | ';
      text.appendChild(separatorSpan);

      const dimSpan = doc.createElementNS(SVG_NS, 'tspan');
      dimSpan.setAttribute('fill', '#8ab4f8');
      dimSpan.textContent = dimText;
      text.appendChild(dimSpan);

      group.appendChild(text);
      svg.appendChild(group);
    }
  }

  #scheduleUpdate = (): void => {
    if (!this.#activeTarget || this.#rafId !== null) {
      return;
    }
    const win = this.#dom.lynxView.ownerDocument.defaultView;
    const raf = win?.requestAnimationFrame ?? globalThis.requestAnimationFrame;
    if (typeof raf === 'function') {
      this.#rafId = raf(() => {
        this.#rafId = null;
        this.#renderHighlight();
      });
    } else {
      this.#renderHighlight();
    }
  };

  #cancelPendingFrame(): void {
    if (this.#rafId === null) {
      return;
    }
    const win = this.#dom.lynxView.ownerDocument.defaultView;
    const caf = win?.cancelAnimationFrame ?? globalThis.cancelAnimationFrame;
    if (typeof caf === 'function') {
      caf(this.#rafId);
    } else {
      clearTimeout(this.#rafId);
    }
    this.#rafId = null;
  }

  #setupTracking(targetNode: Node): void {
    const doc = this.#dom.lynxView.ownerDocument;
    const win = doc.defaultView;

    if (win) {
      win.addEventListener('scroll', this.#scheduleUpdate, {
        capture: true,
        passive: true,
      });
      win.addEventListener('resize', this.#scheduleUpdate, {
        passive: true,
      });
      this.#cleanups.push(() => {
        win.removeEventListener('scroll', this.#scheduleUpdate, true);
        win.removeEventListener('resize', this.#scheduleUpdate);
      });
    }

    // Walk up from targetNode through parentNode and ShadowRoot.host to lynxView
    // and attach scroll/lynxscroll listeners on every ShadowRoot encountered
    // (including shadow roots of ancestor hosts like <x-scroll-view>, since scroll
    // events inside Shadow DOM are non-composed).
    const shadowRoots = new Set<ShadowRoot>();
    let current: Node | null = targetNode;
    while (current) {
      if (current.nodeType === 1) {
        const hostShadow = (current as HTMLElement).shadowRoot;
        if (hostShadow) {
          shadowRoots.add(hostShadow);
        }
      }
      if (current.nodeType === 11 && 'host' in current) {
        const sr = current as ShadowRoot;
        shadowRoots.add(sr);
        current = sr.host;
        continue;
      }
      if (current === this.#dom.lynxView) {
        break;
      }
      current = current.parentNode;
    }

    if (this.#dom.lynxView.shadowRoot) {
      shadowRoots.add(this.#dom.lynxView.shadowRoot);
    }

    for (const sr of shadowRoots) {
      sr.addEventListener('scroll', this.#scheduleUpdate, {
        capture: true,
        passive: true,
      });
      sr.addEventListener('lynxscroll', this.#scheduleUpdate, {
        capture: true,
        passive: true,
      });
      this.#cleanups.push(() => {
        sr.removeEventListener('scroll', this.#scheduleUpdate, true);
        sr.removeEventListener('lynxscroll', this.#scheduleUpdate, true);
      });
    }

    const ResizeObserverCtor = win?.ResizeObserver
      ?? (typeof ResizeObserver !== 'undefined' ? ResizeObserver : undefined);
    if (typeof ResizeObserverCtor !== 'undefined') {
      const resizeObserver = new ResizeObserverCtor(() => {
        this.#scheduleUpdate();
      });
      resizeObserver.observe(this.#dom.lynxView);
      const pageEl = this.#dom.lynxView.shadowRoot?.querySelector(
        '[part="page"]',
      );
      if (pageEl) {
        resizeObserver.observe(pageEl);
      }
      if (targetNode.nodeType === 1) {
        resizeObserver.observe(targetNode as Element);
      }
      this.#cleanups.push(() => {
        resizeObserver.disconnect();
      });
    }

    const MutationObserverCtor = win?.MutationObserver
      ?? (typeof MutationObserver !== 'undefined'
        ? MutationObserver
        : undefined);
    if (typeof MutationObserverCtor !== 'undefined') {
      const observeRoot = this.#dom.lynxView.shadowRoot ?? this.#dom.lynxView;
      const mutationObserver = new MutationObserverCtor(() => {
        this.#scheduleUpdate();
      });
      mutationObserver.observe(observeRoot, {
        attributes: true,
        childList: true,
        characterData: true,
        subtree: true,
      });
      this.#cleanups.push(() => {
        mutationObserver.disconnect();
      });
    }
  }

  #teardownTracking(): void {
    for (let i = 0; i < this.#cleanups.length; i++) {
      const cleanup = this.#cleanups[i];
      if (cleanup) {
        cleanup();
      }
    }
    this.#cleanups = [];
  }
}
