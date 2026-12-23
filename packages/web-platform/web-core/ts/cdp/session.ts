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
  type CDPRequestMessage,
  type CDPResponseMessage,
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
  readonly #events = new Map<keyof CDPEventMap, Set<(p: unknown) => void>>();
  readonly #messages = new Set<(raw: string) => void>();
  readonly #inspector: LynxInspectorHook;
  #disposed = false;

  constructor(readonly lynxView: HTMLElement) {
    let overlay: OverlayDomain | undefined;
    let css: CSSDomain | undefined;
    const dom = new DOMDomain(
      lynxView,
      (event, params) => this.#emitEvent(event, params),
      () => overlay,
      () => css?.onDocumentUpdated(),
    );
    overlay = new OverlayDomain(dom);
    css = new CSSDomain(dom);
    const page = new PageDomain(dom);

    this.#domains = [dom, overlay, css, page];
    this.#handlers = {
      'DOM.enable': () => dom.enable(),
      'DOM.disable': () => dom.disable(),
      'DOM.getDocument': (p) => dom.getDocument(p),
      'DOM.getNodeForLocation': (p) => dom.getNodeForLocation(p),
      'DOM.getBoxModel': (p) => dom.getBoxModel(p),
      'CSS.enable': () => css.enable(),
      'CSS.disable': () => css.disable(),
      'CSS.getComputedStyleForNode': (p) => css.getComputedStyleForNode(p),
      'CSS.getMatchedStylesForNode': (p) => css.getMatchedStylesForNode(p),
      'CSS.createStyleSheet': (p) => css.createStyleSheet(p),
      'CSS.setStyleSheetText': (p) => css.setStyleSheetText(p),
      'CSS.setStyleTexts': (p) => css.setStyleTexts(p),
      'Overlay.enable': () => overlay.enable(),
      'Overlay.disable': () => overlay.disable(),
      'Overlay.highlightNode': (p) => overlay.highlightNode(p),
      'Overlay.hideHighlight': () => overlay.hideHighlight(),
      'Page.enable': () => page.enable(),
      'Page.disable': () => page.disable(),
      'Page.captureScreenshot': (p) => page.captureScreenshot(p),
    };

    const host = lynxView as InspectableLynxView;
    const previousInspector = host.inspector;
    this.#inspector = {
      reset(notify = true) {
        previousInspector?.reset(notify);
        dom.reset(notify);
      },
    };
    host.inspector = this.#inspector;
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
    if (this.#disposed) throw new CDPProtocolError('Session disposed', -32000);
    if (!Object.prototype.hasOwnProperty.call(this.#handlers, method)) {
      throw new CDPProtocolError(`'${method}' wasn't found`, -32601);
    }
    const handler = this.#handlers[method as keyof CDPMethodMap] as (
      p: Record<string, unknown>,
    ) => unknown;
    return handler(params ?? {});
  }

  handleMessage(message: string): Promise<string>;
  handleMessage(message: CDPRequestMessage): Promise<CDPResponseMessage>;
  async handleMessage(
    message: string | CDPRequestMessage,
  ): Promise<string | CDPResponseMessage> {
    const asString = typeof message === 'string';
    let req: CDPRequestMessage;
    try {
      req = asString ? (JSON.parse(message) as CDPRequestMessage) : message;
    } catch {
      return this.#deliver(
        { id: 0, error: { code: -32700, message: 'Parse error' } },
        true,
      );
    }
    const sid = req?.sessionId !== undefined
      ? { sessionId: req.sessionId }
      : {};
    if (!req || typeof req !== 'object' || typeof req.method !== 'string') {
      const id = typeof req?.id === 'number' ? req.id : 0;
      const error = { code: -32600, message: 'Invalid Request' };
      return this.#deliver({ id, error, ...sid }, asString);
    }
    try {
      const result = await this.send(req.method, req.params);
      return this.#deliver({ id: req.id, result, ...sid }, asString);
    } catch (err) {
      const code = err instanceof CDPProtocolError ? err.code : -32000;
      const msg = err instanceof Error ? err.message : String(err);
      return this.#deliver(
        { id: req.id, error: { code, message: msg }, ...sid },
        asString,
      );
    }
  }

  on<E extends keyof CDPEventMap>(
    event: E,
    listener: (params: CDPEventMap[E]) => void,
  ): () => void {
    let set = this.#events.get(event);
    if (!set) this.#events.set(event, set = new Set());
    set.add(listener as (p: unknown) => void);
    return () => this.off(event, listener);
  }

  off<E extends keyof CDPEventMap>(
    event: E,
    listener: (params: CDPEventMap[E]) => void,
  ): void {
    const set = this.#events.get(event);
    set?.delete(listener as (p: unknown) => void);
    if (set?.size === 0) this.#events.delete(event);
  }

  onMessage(listener: (rawJsonMessage: string) => void): () => void {
    this.#messages.add(listener);
    return () => void this.#messages.delete(listener);
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    const host = this.lynxView as InspectableLynxView;
    if (host.inspector === this.#inspector) delete host.inspector;
    for (const domain of this.#domains) domain.dispose();
    this.#events.clear();
    this.#messages.clear();
  }

  #deliver(
    payload: object,
    asString: boolean,
  ): string | CDPResponseMessage {
    if (asString || this.#messages.size > 0) {
      const raw = JSON.stringify(payload);
      for (const listener of [...this.#messages]) listener(raw);
      if (asString) return raw;
    }
    return payload as CDPResponseMessage;
  }

  #emitEvent<E extends keyof CDPEventMap>(
    event: E,
    params: CDPEventMap[E],
  ): void {
    if (this.#disposed) return;
    const listeners = this.#events.get(event);
    if (listeners) {
      for (const listener of [...listeners]) listener(params);
    }
    if (this.#messages.size > 0) {
      void this.#deliver({ method: event, params }, false);
    }
  }
}
