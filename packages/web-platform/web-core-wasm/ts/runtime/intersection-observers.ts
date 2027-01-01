// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The browser's half of `lynx.createIntersectionObserver`: each observer of a
// card is one browser `IntersectionObserver` over the elements the page draws,
// so native scrolling and the browser's transforms count, as for exposure
// (`exposure-services.ts`).
//
// What Lynx adds to a browser's observer (thresholds, margins, `initialRatio`,
// which entries a card gets) is done in the engine's Worker, by
// `intersection-observer.ts` of `@lynx-js/web-core-wasm-builtins`: this module
// carries out its host member `observeIntersections` and sends back every entry.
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

import type { IntersectionEntry } from '@lynx-js/web-core-wasm-builtins';

import type { CreateIntersectionObserverMessage } from './protocol.js';

export interface IntersectionObserversOptions {
  /** The `LynxViewElement` element, whose border box is the origin of the rectangles. */
  view: HTMLElement;
  /** The implicit root, the page's element, while there is one. */
  page: () => HTMLElement | undefined;
  /** The element that draws node `id`, while it has one. */
  elementOf: (id: number) => HTMLElement | undefined;
  /** The entries of one call of the browser, each target by its node number. */
  onEntries: (observer: number, entries: IntersectionEntry[]) => void;
}

interface Observed {
  root: CreateIntersectionObserverMessage['root'];
  /** `null` for the browser's viewport. */
  rootElement: Element | null;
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
    const drawn = this.#rootElement(root);
    const rootElement = drawn === undefined
      ? document.createElement('div')
      : drawn;
    this.#observers.set(observer, {
      root,
      rootElement,
      options,
      browser: this.#browserObserver(observer, rootElement, options),
      targets: new Map(),
    });
  }

  observe(observer: number, target: number): void {
    const { browser, targets } = this.#observers.get(observer)!;
    const element = this.#options.elementOf(target)
      ?? document.createElement('div');
    targets.set(target, element);
    browser.observe(element);
  }

  drop(observer: number): void {
    this.#observers.get(observer)!.browser.disconnect();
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
    for (const { browser } of this.#observers.values()) browser.disconnect();
    this.#observers.clear();
  }

  /** `null` for the browser's viewport, `undefined` for a root that is not drawn. */
  #rootElement(root: Observed['root']): HTMLElement | null | undefined {
    if (root === 'screen') return null;
    return root === 'page'
      ? this.#options.page()
      : this.#options.elementOf(root);
  }

  #browserObserver(
    number: number,
    root: Element | null,
    options: Observed['options'],
  ): IntersectionObserver {
    return new IntersectionObserver(
      (entries, browser) => {
        // A browser calls a disconnected observer with what it had queued.
        const observed = this.#observers.get(number);
        if (observed?.browser === browser) {
          this.#report(number, observed, entries);
        }
      },
      { ...options, root },
    );
  }

  #report(
    observer: number,
    { root, targets }: Observed,
    entries: IntersectionObserverEntry[],
  ): void {
    const nodes = new Map(
      [...targets].map(([node, element]) => [element, node]),
    );
    const { left, top } = root === 'screen'
      ? { left: 0, top: 0 }
      : this.#options.view.getBoundingClientRect();
    const placed = (rect: DOMRectReadOnly) => ({
      left: rect.left - left,
      right: rect.right - left,
      top: rect.top - top,
      bottom: rect.bottom - top,
    });
    this.#options.onEntries(
      observer,
      entries.flatMap((entry) => {
        // A target whose element was exchanged since.
        const target = nodes.get(entry.target);
        return target === undefined ? [] : [{
          target,
          isIntersecting: entry.isIntersecting,
          intersectionRatio: entry.intersectionRatio,
          rootBounds: entry.rootBounds && placed(entry.rootBounds),
          boundingClientRect: placed(entry.boundingClientRect),
          intersectionRect: placed(entry.intersectionRect),
        }];
      }),
    );
  }
}
