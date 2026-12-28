// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The Overlay domain: the highlight of one node, an SVG in the page above
// everything else. It stands at the content box of the view, so what is drawn
// in it has the protocol's coordinates.
//
// The browser scrolls and moves the element of the node without the session
// hearing of it, so the highlight is drawn again in every frame, by the rule of
// `DOM.getBoxModel`. The widths of the margin, the border and the padding are
// the engine's and change with a flush alone, so they are asked for again after
// each one. While an answer is under way the flushes that come are answered by
// one more question. The highlight ends when there is no box any more: the node
// is gone or has none, or its id was dropped.

import { checkObject, fail, NO_NODE } from '../shared/cdp-params.ts';
import type { InspectedBox } from '../shared/inspector-calls.ts';
import { ask } from './ask.ts';
import { boxModelOf, contentBox } from './box-model.ts';
import type { DomDomain } from './dom.ts';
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

/** The highlight that is shown, and what the engine last said of its node. */
interface Highlight {
  svg: SVGElement;
  node: number;
  box: InspectedBox;
  /** An answer is under way. */
  asking: boolean;
  /** A flush was applied since it was asked for. */
  stale: boolean;
}

export class OverlayDomain {
  readonly #dom: DomDomain;
  #shown: Highlight | undefined;
  #frame = 0;
  /** Counts what shows or hides a highlight, so an answer that comes after a later one shows nothing. */
  #turn = 0;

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
    this.#turn += 1;
    cancelAnimationFrame(this.#frame);
    this.#shown?.svg.remove();
    this.#shown = undefined;
    return {};
  }

  /** A flush of the card was applied. */
  flushed(): void {
    if (this.#shown !== undefined) void this.#askAgain(this.#shown);
  }

  async highlightNode(
    params: CDPParams<'Overlay.highlightNode'>,
  ): Promise<EmptyResult> {
    const { highlightConfig: config } = params;
    checkObject(config, 'highlightConfig');
    const node = this.#dom.element(params);
    this.#turn += 1;
    const turn = this.#turn;
    const box = await ask(this.#dom.card(), 'box', node) ?? fail(NO_NODE);
    if (turn !== this.#turn) return {};
    this.hideHighlight();
    if (!box.connected) fail('Node is detached from document');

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

    const draw = (): void => {
      const { numbers, wire, name } = shown.box;
      if (typeof numbers === 'string') {
        this.hideHighlight();
        return;
      }
      const drawn = wire === undefined
        ? undefined
        : this.#dom.view.inspectedCard?.elementOf(wire);
      const model = boxModelOf(numbers, drawn, this.#dom.view);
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
    const shown: Highlight = { svg, node, box, asking: false, stale: false };
    this.#shown = shown;
    document.documentElement.append(svg);
    draw();
    return {};
  }

  async #askAgain(shown: Highlight): Promise<void> {
    if (shown.asking) {
      shown.stale = true;
      return;
    }
    shown.asking = true;
    let box: InspectedBox | undefined;
    try {
      box = await ask(this.#dom.view.inspectedCard, 'box', shown.node);
    } catch {
      // The node is gone.
    }
    shown.asking = false;
    if (this.#shown !== shown) return;
    if (box === undefined) {
      this.hideHighlight();
      return;
    }
    shown.box = box;
    if (!shown.stale) return;
    shown.stale = false;
    await this.#askAgain(shown);
  }
}
