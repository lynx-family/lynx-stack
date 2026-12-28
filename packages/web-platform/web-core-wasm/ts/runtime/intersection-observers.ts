// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The browser's half of `lynx.createIntersectionObserver`: the W3C
// intersection observers of the main-thread realm, each one browser
// `IntersectionObserver` over the elements the page draws, so native scrolling
// and the browser's transforms count, as for exposure
// (`exposure-services.ts`).
//
// What Lynx adds to a W3C observer (thresholds, margins, `initialRatio`, which
// entries a card gets) is `web-core-wasm:intersection-observer`'s, in the
// engine's realm: this module carries out its three host members
// (`ts/builtins/native.d.ts`) and sends back every entry.
//
// The implicit root is the page's element, as in web-core. It fills the view
// and clips the page, and a browser applies the clip of every element between
// a target and the root before it looks at the root's margins: with the
// `LynxViewElement` element as the root, a margin would never reach a target
// outside the page's box.
//
// A node keeps its number while the engine destroys its element and creates
// another, so what is observed is the node. A node without an element is
// observed by an element outside the document: the one it had last, or an
// empty one. The browser reports such a target once as not intersecting, with
// empty rectangles, as it reports a target without a box, and in the frame it
// would. A root without an element is one outside the document in the same
// way, with which no target intersects. A browser observer cannot change its
// root, so a new root element gets a new one, which reports every target
// again.
//
// `exposure-services.ts` follows its nodes by the same two calls,
// `elementChanged` and `afterFlush`, but has one observer per node with a root
// and options read from the element, and ends the exposure of a node whose
// element goes. The two have no code in common beyond a set of numbers.

import { toMessageTime } from '../shared/message-time.ts';
import type { CreateIntersectionObserverMessage } from './protocol.ts';

export interface IntersectionObserversOptions {
  /** The `LynxViewElement` element, whose border box is the origin of the rectangles. */
  view: HTMLElement;
  /** The implicit root, the page's element, while there is one. */
  page: () => HTMLElement | undefined;
  /** The element that draws node `id`, while it has one. */
  elementOf: (id: number) => HTMLElement | undefined;
  /** The entries of one call of the browser, each target by its node number. */
  onEntries: (observer: number, entries: Float64Array) => void;
}

interface Observed {
  /** `null` for the page. */
  root: number | null;
  rootElement: Element;
  options: { rootMargin: string; threshold: number[] };
  browser: IntersectionObserver;
  /** By node, the element observed for it. */
  targets: Map<number, Element>;
}

export class IntersectionObservers {
  readonly #options: IntersectionObserversOptions;
  readonly #observers = new Map<number, Observed>();
  readonly #changed = new Set<number>();

  constructor(options: IntersectionObserversOptions) {
    this.#options = options;
  }

  create(
    { observer, root, margins, thresholds }: CreateIntersectionObserverMessage,
  ): void {
    const options = { rootMargin: margins.join(' '), threshold: thresholds };
    const rootElement = this.#rootElement(root)
      ?? document.createElement('div');
    this.#observers.set(observer, {
      root,
      rootElement,
      options,
      browser: this.#browserObserver(observer, rootElement, options),
      targets: new Map(),
    });
  }

  observe(observer: number, target: number): void {
    const observed = this.#observers.get(observer);
    if (observed === undefined || observed.targets.has(target)) return;
    const element = this.#options.elementOf(target)
      ?? document.createElement('div');
    observed.targets.set(target, element);
    observed.browser.observe(element);
  }

  drop(observer: number): void {
    this.#observers.get(observer)?.browser.disconnect();
    this.#observers.delete(observer);
  }

  elementChanged(id: number): void {
    if (this.#observers.size !== 0) this.#changed.add(id);
  }

  /** Observes the elements the flush gave to observed nodes. */
  afterFlush(): void {
    if (this.#changed.size === 0) return;
    for (const [number, observed] of this.#observers) {
      const { rootElement, options, targets } = observed;
      observed.rootElement = this.#rootElement(observed.root) ?? rootElement;
      const moved = observed.rootElement !== rootElement;
      if (moved) {
        observed.browser.disconnect();
        observed.browser = this.#browserObserver(
          number,
          observed.rootElement,
          options,
        );
      }
      for (const [target, before] of targets) {
        const element = this.#changed.has(target)
          ? (this.#options.elementOf(target) ?? before)
          : before;
        if (element !== before) {
          observed.browser.unobserve(before);
          targets.set(target, element);
        }
        if (moved || element !== before) observed.browser.observe(element);
      }
    }
    this.#changed.clear();
  }

  dispose(): void {
    for (const observer of [...this.#observers.keys()]) this.drop(observer);
    this.#changed.clear();
  }

  #rootElement(root: number | null): HTMLElement | undefined {
    return root === null ? this.#options.page() : this.#options.elementOf(root);
  }

  #browserObserver(
    number: number,
    root: Element,
    options: Observed['options'],
  ): IntersectionObserver {
    return new IntersectionObserver(
      (entries, browser) => {
        // A browser calls a disconnected observer with what it had queued.
        const observed = this.#observers.get(number);
        if (observed?.browser === browser) {
          this.#report(number, observed.targets, entries);
        }
      },
      { ...options, root },
    );
  }

  #report(
    observer: number,
    targets: ReadonlyMap<number, Element>,
    entries: IntersectionObserverEntry[],
  ): void {
    const nodes = new Map(
      [...targets].map(([node, element]) => [element, node]),
    );
    const origin = this.#options.view.getBoundingClientRect();
    const fields: number[] = [];
    for (
      const {
        target,
        isIntersecting,
        intersectionRatio,
        time,
        rootBounds,
        boundingClientRect,
        intersectionRect,
      } of entries
    ) {
      const node = nodes.get(target);
      if (node === undefined) continue;
      fields.push(
        node,
        isIntersecting ? 1 : 0,
        intersectionRatio,
        toMessageTime(time),
      );
      for (
        const rect of [
          rootBounds ?? new DOMRect(),
          boundingClientRect,
          intersectionRect,
        ]
      ) {
        // All zero is the browser's rectangle of what has no box, which has no place in the view either.
        const placed = rect.x !== 0 || rect.y !== 0 || rect.width !== 0
          || rect.height !== 0;
        fields.push(
          placed ? rect.x - origin.x : 0,
          placed ? rect.y - origin.y : 0,
          rect.width,
          rect.height,
        );
      }
    }
    if (fields.length !== 0) {
      this.#options.onEntries(observer, new Float64Array(fields));
    }
  }
}
