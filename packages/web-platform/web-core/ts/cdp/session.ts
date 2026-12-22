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
} from './types.js';

const COMMANDS = new Set(
  'DOM.enable DOM.disable DOM.getDocument DOM.getNodeForLocation DOM.getBoxModel CSS.enable CSS.disable CSS.getComputedStyleForNode CSS.getMatchedStylesForNode CSS.createStyleSheet CSS.setStyleSheetText CSS.setStyleTexts Overlay.enable Overlay.disable Overlay.highlightNode Overlay.hideHighlight Page.enable Page.disable Page.captureScreenshot'
    .split(' '),
);

type DomainKey = 'Overlay' | 'CSS' | 'Page' | 'DOM';
type DomainTarget = { dispose(): void } & Record<string, unknown>;

/** Mocked Chrome DevTools Protocol (CDP) session attached to a `<lynx-view>`. */
export class LynxCDPSession {
  readonly #domains: Record<DomainKey, DomainTarget>;
  readonly #events = new Map<keyof CDPEventMap, Set<(p: unknown) => void>>();
  readonly #messages = new Set<(raw: string) => void>();
  #disposed = false;

  constructor(readonly lynxView: HTMLElement) {
    let overlay: OverlayDomain | undefined;
    let css: CSSDomain | undefined;
    const dom = new DOMDomain(
      lynxView,
      (e, p) => this.#emitEvent(e, p),
      () => overlay,
      () => css?.onDocumentUpdated(),
    );
    overlay = new OverlayDomain(dom);
    css = new CSSDomain(dom);
    const Page = new PageDomain(lynxView);
    const domains = { Overlay: overlay, CSS: css, Page, DOM: dom };
    this.#domains = domains as unknown as Record<DomainKey, DomainTarget>;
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
    if (!COMMANDS.has(method)) {
      throw new CDPProtocolError(`'${method}' wasn't found`, -32601);
    }
    const [d, a] = method.split('.') as [DomainKey, string];
    const target = this.#domains[d];
    return (target[a] as (p: unknown) => unknown).call(target, params ?? {});
  }

  handleMessage(message: string): Promise<string>;
  handleMessage(message: CDPRequestMessage): Promise<CDPResponseMessage>;
  async handleMessage(
    message: string | CDPRequestMessage,
  ): Promise<string | CDPResponseMessage> {
    const isStr = typeof message === 'string';
    let req: CDPRequestMessage;
    try {
      req = isStr ? (JSON.parse(message) as CDPRequestMessage) : message;
    } catch {
      const err = { code: -32700, message: 'Parse error' };
      return this.#finish({ id: 0, error: err }, true);
    }
    const sid = req?.sessionId !== undefined
      ? { sessionId: req.sessionId }
      : {};
    if (!req || typeof req !== 'object' || typeof req.method !== 'string') {
      const id = typeof req?.id === 'number' ? req.id : 0;
      const err = { code: -32600, message: 'Invalid Request' };
      return this.#finish({ id, error: err, ...sid }, isStr);
    }
    try {
      const result = await this.send(req.method, req.params);
      return this.#finish({ id: req.id, result, ...sid }, isStr);
    } catch (e) {
      const code = e instanceof CDPProtocolError ? e.code : -32000;
      const msg = e instanceof Error ? e.message : String(e);
      return this.#finish(
        { id: req.id, error: { code, message: msg }, ...sid },
        isStr,
      );
    }
  }

  dispatchMessage(message: string): Promise<string>;
  dispatchMessage(message: CDPRequestMessage): Promise<CDPResponseMessage>;
  dispatchMessage(
    message: string | CDPRequestMessage,
  ): Promise<string | CDPResponseMessage> {
    return typeof message === 'string'
      ? this.handleMessage(message)
      : this.handleMessage(message);
  }

  on<E extends keyof CDPEventMap>(
    event: E,
    listener: (params: CDPEventMap[E]) => void,
  ): () => void {
    const set = this.#events.get(event) ?? new Set();
    this.#events.set(event, set);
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
    for (const d of Object.values(this.#domains)) d.dispose();
    this.#events.clear();
    this.#messages.clear();
  }

  #finish(
    res: CDPResponseMessage,
    isStr: boolean,
  ): string | CDPResponseMessage {
    if (isStr || this.#messages.size > 0) {
      const raw = JSON.stringify(res);
      for (const fn of Array.from(this.#messages)) fn(raw);
      if (isStr) return raw;
    }
    return res;
  }

  #emitEvent<E extends keyof CDPEventMap>(
    event: E,
    params: CDPEventMap[E],
  ): void {
    if (this.#disposed) return;
    const set = this.#events.get(event);
    if (set) { for (const fn of Array.from(set)) fn(params); }
    if (this.#messages.size > 0) {
      const raw = JSON.stringify({ method: event, params });
      for (const fn of Array.from(this.#messages)) fn(raw);
    }
  }
}
