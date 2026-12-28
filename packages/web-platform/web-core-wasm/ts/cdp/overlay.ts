// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The Overlay domain: the highlight of one node, an SVG in the page above
// everything else. It stands at the content box of the view, so what is drawn
// in it has the protocol's coordinates.
//
// The card scrolls and changes without the session hearing of it, so the
// highlight is drawn again in every frame, by the rule of `DOM.getBoxModel`. It
// ends when that has no answer any more: the node is gone or has no box, or its
// id was dropped.

import { contentBox } from './box-model.ts';
import { type DomDomain, isConnected } from './dom.ts';
import { checkObject, fail } from './params.ts';
import {
  type CDPParams,
  CDP_OVERLAY_ATTRIBUTE,
  type EmptyResult,
  type Quad,
  type RGBA,
} from './types.ts';

const SVG = 'http://www.w3.org/2000/svg';
const CONTENT = 'rgba(111, 168, 220, 0.66)';
const OUTLINE = 'rgba(255, 229, 153, 0.66)';

function color(value: RGBA | undefined, otherwise: string): string {
  if (value === undefined) return otherwise;
  const { r, g, b, a = 1 } = value;
  return `rgba(${String(r)}, ${String(g)}, ${String(b)}, ${String(a)})`;
}

function shape(
  parent: SVGElement,
  name: string,
  attributes: Record<string, string>,
): SVGElement {
  const element = document.createElementNS(SVG, name) as SVGElement;
  for (const [attribute, value] of Object.entries(attributes)) {
    element.setAttribute(attribute, value);
  }
  parent.append(element);
  return element;
}

/** The area of `outer` that is not in `inner`, filled by `evenodd`. */
function ring(outer: Quad, inner: Quad): string {
  return `M${outer.join(' ')}Z M${inner.join(' ')}Z`;
}

export class OverlayDomain {
  readonly #dom: DomDomain;
  #svg: SVGElement | undefined;
  #frame = 0;

  constructor(dom: DomDomain) {
    this.#dom = dom;
  }

  enable(): EmptyResult {
    return {};
  }

  disable(): EmptyResult {
    return this.hideHighlight();
  }

  dispose(): void {
    this.hideHighlight();
  }

  hideHighlight(): EmptyResult {
    cancelAnimationFrame(this.#frame);
    this.#svg?.remove();
    this.#svg = undefined;
    return {};
  }

  highlightNode(params: CDPParams<'Overlay.highlightNode'>): EmptyResult {
    const { highlightConfig: config } = params;
    checkObject(config, 'highlightConfig');
    const node = this.#dom.element(params);
    const { engine } = this.#dom.card();
    this.hideHighlight();
    if (!isConnected(engine, node)) fail('Node is detached from document');

    const svg = document.createElementNS(SVG, 'svg') as SVGElement;
    svg.setAttribute(CDP_OVERLAY_ATTRIBUTE, 'true');
    svg.style.cssText =
      'position: fixed; overflow: visible; pointer-events: none; z-index: 2147483647';
    const content = shape(svg, 'polygon', {
      fill: color(config.contentColor, CONTENT),
    });
    const border = shape(svg, 'polygon', {
      fill: 'none',
      stroke: color(config.borderColor, OUTLINE),
      'stroke-width': '1',
    });
    const area = (value: RGBA | undefined): SVGElement =>
      shape(svg, 'path', {
        fill: color(value, 'none'),
        'fill-rule': 'evenodd',
      });
    const padding = area(config.paddingColor);
    const margin = area(config.marginColor);
    const label = config.showInfo
      ? shape(svg, 'text', {
        fill: '#202124',
        'font-family': 'ui-monospace, monospace',
        'font-size': '11',
      })
      : undefined;
    const name = engine.tagName(node);

    const draw = (): void => {
      let model;
      try {
        ({ model } = this.#dom.getBoxModel(params));
      } catch {
        this.hideHighlight();
        return;
      }
      const { left, top, right, bottom } = contentBox(this.#dom.view);
      svg.style.left = `${String(left)}px`;
      svg.style.top = `${String(top)}px`;
      svg.style.width = `${String(right - left)}px`;
      svg.style.height = `${String(bottom - top)}px`;
      content.setAttribute('points', model.content.join(' '));
      border.setAttribute('points', model.border.join(' '));
      padding.setAttribute('d', ring(model.padding, model.content));
      margin.setAttribute('d', ring(model.margin, model.border));
      if (label !== undefined) {
        const [x, y] = model.border;
        // Above the box, or under it where the view has no room above.
        label.setAttribute('x', String(Math.max(4, x)));
        label.setAttribute('y', String(y > 20 ? y - 6 : model.border[5] + 14));
        label.textContent = `${name} ${String(model.width)} × ${
          String(model.height)
        }`;
      }
      this.#frame = requestAnimationFrame(draw);
    };
    this.#svg = svg;
    document.documentElement.append(svg);
    draw();
    return {};
  }
}
