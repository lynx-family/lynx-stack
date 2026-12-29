// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// A session of the Chrome DevTools Protocol with one `LynxViewElement`: an object in
// the page, without a transport or JSON text.
//
// The card's tree and styles are in the engine's Worker. What a method reads or
// changes there is one call, whose reads are of one moment, and the calls are
// answered in the order of `send`. The session is told of the end of a card, and
// of each flush the page has applied, by the `inspector` it sets on the view,
// and of the next card by the view's `load`, which comes with the flush of its
// first screen.

import type { InspectorHook } from '../shared/inspected-card.ts';
import { CssDomain } from './css.ts';
import { DomDomain } from './dom.ts';
import { OverlayDomain } from './overlay.ts';
import { PageDomain } from './page.ts';
import {
  type CDPEventMap,
  type CDPMethodMap,
  type CDPParams,
  CDPProtocolError,
  type CDPResult,
} from './types.ts';
import type { InspectableView } from './view.ts';

type Method = keyof CDPMethodMap;
type Event = keyof CDPEventMap;

type Handlers = {
  [M in Method]: (
    params: NonNullable<CDPParams<M>>,
  ) => CDPResult<M> | Promise<CDPResult<M>>;
};

type Listener<E extends Event> = (params: CDPEventMap[E]) => void;

export class LynxCDPSession {
  readonly lynxView: HTMLElement;
  readonly #handlers: ReadonlyMap<string, (params: never) => unknown>;
  readonly #domains: readonly { dispose(): void }[];
  readonly #listeners = new Map<string, Set<(params: never) => void>>();
  readonly #inspector: InspectorHook;
  #disposed = false;

  constructor(lynxView: HTMLElement) {
    this.lynxView = lynxView;
    const view: InspectableView = lynxView;
    const dom = new DomDomain(view, {
      onDisable: () => {
        overlay.hideHighlight();
      },
      onReset: () => {
        overlay.hideHighlight();
        css.forget();
      },
      onDocumentUpdated: () => {
        this.#emit('DOM.documentUpdated', {});
      },
    });
    const css = new CssDomain(dom);
    const overlay = new OverlayDomain(dom);
    const page = new PageDomain(view);
    // The sheets last, since removing one calls into the card.
    this.#domains = [overlay, page, dom, css];
    const handlers: Handlers = {
      'DOM.enable': () => dom.enable(),
      'DOM.disable': () => dom.disable(),
      'DOM.getDocument': (params) => dom.getDocument(params),
      'DOM.getNodeForLocation': (params) => dom.getNodeForLocation(params),
      'DOM.getBoxModel': (params) => dom.getBoxModel(params),
      'CSS.enable': () => css.enable(),
      'CSS.disable': () => css.disable(),
      'CSS.getComputedStyleForNode': (params) =>
        css.getComputedStyleForNode(params),
      'CSS.getMatchedStylesForNode': (params) =>
        css.getMatchedStylesForNode(params),
      'CSS.createStyleSheet': () => css.createStyleSheet(),
      'CSS.setStyleSheetText': (params) => css.setStyleSheetText(params),
      'CSS.setStyleTexts': (params) => css.setStyleTexts(params),
      'Overlay.enable': () => overlay.enable(),
      'Overlay.disable': () => overlay.disable(),
      'Overlay.highlightNode': (params) => overlay.highlightNode(params),
      'Overlay.hideHighlight': () => overlay.hideHighlight(),
      'Page.enable': () => page.enable(),
      'Page.disable': () => page.disable(),
      'Page.captureScreenshot': (params) => page.captureScreenshot(params),
    };
    this.#handlers = new Map(Object.entries(handlers));
    this.#inspector = {
      reset: (notify = true) => {
        dom.reset(notify);
      },
      flushed: () => {
        overlay.flushed();
      },
    };
    view.inspector = this.#inspector;
  }

  get isDisposed(): boolean {
    return this.#disposed;
  }

  /** Runs `method`; rejects with a `CDPProtocolError`. */
  send<M extends string>(
    method: M,
    params?: M extends Method ? CDPParams<M> : Record<string, unknown>,
  ): Promise<M extends Method ? CDPResult<M> : unknown>;
  async send(method: string, params: object = {}): Promise<unknown> {
    if (this.#disposed) throw new CDPProtocolError('Session disposed');
    const handler = this.#handlers.get(method);
    if (handler === undefined) {
      throw new CDPProtocolError(`'${method}' wasn't found`, -32601);
    }
    return await handler(params as never);
  }

  /** Calls `listener` at every `event`; the function it returns ends that. */
  on<E extends Event>(event: E, listener: Listener<E>): () => void {
    let listeners = this.#listeners.get(event);
    if (listeners === undefined) {
      listeners = new Set();
      this.#listeners.set(event, listeners);
    }
    listeners.add(listener);
    return () => {
      this.off(event, listener);
    };
  }

  off<E extends Event>(event: E, listener: Listener<E>): void {
    this.#listeners.get(event)?.delete(listener);
  }

  /** Ends the session: its highlight and its capture go, and the sheets it created once the engine has heard of it. A second call does nothing. */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#listeners.clear();
    const view: InspectableView = this.lynxView;
    if (view.inspector === this.#inspector) delete view.inspector;
    for (const domain of this.#domains) domain.dispose();
  }

  #emit<E extends Event>(event: E, params: CDPEventMap[E]): void {
    for (const listener of [...(this.#listeners.get(event) ?? [])]) {
      listener(params as never);
    }
  }
}
