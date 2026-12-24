// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { CDP_OVERLAY_ATTRIBUTE, CDPProtocolError } from './types.js';
import type * as CDP from './types.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

function formatRgba(color: CDP.RGBA | undefined, fallback: string): string {
  return color
    ? `rgba(${color.r}, ${color.g}, ${color.b}, ${color.a ?? 1})`
    : fallback;
}

export class OverlayDomain {
  #svg: SVGSVGElement | null = null;
  #rafId: number | null = null;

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
    this.hideHighlight();
    if (!element.isConnected) {
      throw new CDPProtocolError('Node is detached from document', -32000);
    }

    const { highlightConfig } = params;
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute(CDP_OVERLAY_ATTRIBUTE, 'true');
    svg.style.cssText =
      'position:fixed;pointer-events:none;z-index:2147483647;overflow:visible;';

    const polygon = document.createElementNS(SVG_NS, 'polygon');
    polygon.setAttribute(
      'fill',
      formatRgba(highlightConfig.contentColor, 'rgba(111, 168, 220, 0.66)'),
    );

    const outline = document.createElementNS(SVG_NS, 'polygon');
    outline.setAttribute('fill', 'none');
    outline.setAttribute(
      'stroke',
      formatRgba(highlightConfig.borderColor, 'rgba(255, 229, 153, 0.66)'),
    );
    outline.setAttribute('stroke-width', '1');
    svg.append(polygon, outline);

    let label: SVGTextElement | null = null;
    if (highlightConfig.showInfo) {
      label = document.createElementNS(SVG_NS, 'text');
      label.setAttribute('fill', '#202124');
      label.setAttribute('font-family', 'ui-monospace, monospace');
      label.setAttribute('font-size', '11');
      svg.appendChild(label);
    }

    document.documentElement.appendChild(svg);
    this.#svg = svg;

    const draw = () => {
      if (!element.isConnected) {
        this.hideHighlight();
        return;
      }

      try {
        const viewport = this.dom.getContentViewport();
        svg.style.left = `${viewport.left}px`;
        svg.style.top = `${viewport.top}px`;
        svg.style.width = `${viewport.width}px`;
        svg.style.height = `${viewport.height}px`;

        const model = this.dom.computeBoxModel(element);
        polygon.setAttribute('points', model.content.join(' '));
        outline.setAttribute('points', model.border.join(' '));

        if (label) {
          label.setAttribute('x', String(Math.max(4, model.border[0])));
          label.setAttribute(
            'y',
            String(
              model.border[1] > 20 ? model.border[1] - 6 : model.border[5] + 14,
            ),
          );
          label.textContent =
            `${element.localName} ${model.width} × ${model.height}`;
        }

        this.#rafId = requestAnimationFrame(draw);
      } catch {
        this.hideHighlight();
      }
    };

    draw();
    return {};
  }

  hideHighlight(): CDP.EmptyResult {
    if (this.#rafId !== null) {
      cancelAnimationFrame(this.#rafId);
      this.#rafId = null;
    }
    this.#svg?.remove();
    this.#svg = null;
    return {};
  }
}
