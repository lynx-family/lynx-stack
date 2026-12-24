// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { CSSDomain } from './cssDomain.js';
import { DOMDomain } from './domDomain.js';
import { OverlayDomain } from './overlayDomain.js';
import { PageDomain } from './pageDomain.js';
import {
  CDPProtocolError,
  type CDPEventMap,
  type CDPMethodMap,
  type LynxInspectorHook,
} from './types.js';

type CommandRegistry = {
  [M in keyof CDPMethodMap]: (
    params: NonNullable<CDPMethodMap[M]['params']>,
  ) => CDPMethodMap[M]['result'] | Promise<CDPMethodMap[M]['result']>;
};

interface InspectableLynxView extends HTMLElement {
  inspector?: LynxInspectorHook;
}

/** Mocked Chrome DevTools Protocol (CDP) session attached to a `<lynx-view>`. */
export class LynxCDPSession {
  readonly #handlers: CommandRegistry;
  readonly #domains: Array<{ dispose(): void }>;
  readonly #events = new Map<
    keyof CDPEventMap,
    Set<(params: unknown) => void>
  >();
  readonly #inspector: LynxInspectorHook;
  #disposed = false;

  constructor(readonly lynxView: HTMLElement) {
    const dom = new DOMDomain(lynxView, {
      emitEvent: (event, params) => this.#emitEvent(event, params),
      onDisable: () => overlay.hideHighlight(),
      onReset: () => {
        overlay.hideHighlight();
        css.onDocumentUpdated();
      },
    });
    const overlay = new OverlayDomain(dom);
    const css = new CSSDomain(dom);
    const page = new PageDomain(dom);

    this.#domains = [dom, overlay, css, page];
    this.#handlers = {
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
      'CSS.createStyleSheet': (params) => css.createStyleSheet(params),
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

    this.#inspector = { reset: (notify = true) => dom.reset(notify) };
    (lynxView as InspectableLynxView).inspector = this.#inspector;
  }

  get isDisposed(): boolean {
    return this.#disposed;
  }

  send<M extends keyof CDPMethodMap>(
    method: M,
    params?: CDPMethodMap[M]['params'],
  ): Promise<CDPMethodMap[M]['result']>;
  send(method: string, params?: Record<string, unknown>): Promise<unknown>;
  async send(
    method: string,
    params?: Record<string, unknown>,
  ): Promise<unknown> {
    if (this.#disposed) {
      throw new CDPProtocolError('Session disposed', -32000);
    }
    if (!Object.prototype.hasOwnProperty.call(this.#handlers, method)) {
      throw new CDPProtocolError(`'${method}' wasn't found`, -32601);
    }
    const handler = this.#handlers[method as keyof CDPMethodMap] as (
      params: Record<string, unknown>,
    ) => unknown;
    return handler(params ?? {});
  }

  on<E extends keyof CDPEventMap>(
    event: E,
    listener: (params: CDPEventMap[E]) => void,
  ): () => void {
    let listeners = this.#events.get(event);
    if (!listeners) {
      listeners = new Set();
      this.#events.set(event, listeners);
    }
    listeners.add(listener as (params: unknown) => void);
    return () => this.off(event, listener);
  }

  off<E extends keyof CDPEventMap>(
    event: E,
    listener: (params: CDPEventMap[E]) => void,
  ): void {
    const listeners = this.#events.get(event);
    listeners?.delete(listener as (params: unknown) => void);
    if (listeners?.size === 0) {
      this.#events.delete(event);
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    const host = this.lynxView as InspectableLynxView;
    if (host.inspector === this.#inspector) {
      delete host.inspector;
    }
    for (const domain of this.#domains) {
      domain.dispose();
    }
    this.#events.clear();
  }

  #emitEvent<E extends keyof CDPEventMap>(
    event: E,
    params: CDPEventMap[E],
  ): void {
    if (this.#disposed) return;
    const listeners = this.#events.get(event);
    if (!listeners) return;
    for (const listener of [...listeners]) {
      listener(params);
    }
  }
}
