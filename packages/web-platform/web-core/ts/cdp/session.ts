// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { CSSDomain } from './cssDomain.js';
import { DOMDomain } from './domDomain.js';
import { OverlayDomain } from './overlayDomain.js';
import { PageDomain } from './pageDomain.js';
import {
  CDPProtocolError,
  type CaptureScreenshotParams,
  type CDPEventMap,
  type CDPEventMessage,
  type CDPMethodMap,
  type CDPRequestMessage,
  type CDPResponseMessage,
  type CreateStyleSheetParams,
  type GetBoxModelParams,
  type GetComputedStyleForNodeParams,
  type GetDocumentParams,
  type GetMatchedStylesForNodeParams,
  type GetNodeForLocationParams,
  type HighlightNodeParams,
  type SetStyleSheetTextParams,
  type SetStyleTextsParams,
} from './types.js';

/**
 * Mocked Chrome DevTools Protocol (CDP) session attached to a `<lynx-view>` element.
 *
 * Coordinates the `DOM`, `CSS`, `Overlay`, and `Page` domains and exposes both
 * typed programmatic dispatch (`send`) and JSON-RPC wire transport (`handleMessage`).
 */
export class LynxCDPSession {
  readonly lynxView: HTMLElement;
  readonly #dom: DOMDomain;
  readonly #overlay: OverlayDomain;
  readonly #css: CSSDomain;
  readonly #page: PageDomain;
  readonly #eventListeners = new Map<
    keyof CDPEventMap,
    Set<(params: unknown) => void>
  >();
  readonly #messageListeners = new Set<(rawJsonMessage: string) => void>();
  #disposed = false;

  constructor(lynxView: HTMLElement) {
    this.lynxView = lynxView;
    this.#dom = new DOMDomain(
      lynxView,
      (event, params) => this.#emitEvent(event, params),
      () => this.#overlay,
      () => this.#css?.onDocumentUpdated(),
    );
    this.#overlay = new OverlayDomain(this.#dom);
    this.#css = new CSSDomain(this.#dom);
    this.#page = new PageDomain(lynxView);
  }

  /**
   * Sends a CDP command to this session and resolves with the command result.
   */
  send<M extends keyof CDPMethodMap>(
    method: M,
    params?: CDPMethodMap[M]['params'],
  ): Promise<CDPMethodMap[M]['result']>;
  send(
    method: string,
    params?: Record<string, unknown>,
  ): Promise<unknown>;
  async send(
    method: string,
    params?: Record<string, unknown>,
  ): Promise<unknown> {
    if (this.#disposed) {
      throw new CDPProtocolError('CDP session has been disposed', -32000);
    }

    switch (method) {
      case 'DOM.enable':
        return this.#dom.enable();
      case 'DOM.disable':
        return this.#dom.disable();
      case 'DOM.getDocument':
        return this.#dom.getDocument(params as GetDocumentParams | undefined);
      case 'DOM.getNodeForLocation':
        return this.#dom.getNodeForLocation(
          (params ?? {}) as unknown as GetNodeForLocationParams,
        );
      case 'DOM.getBoxModel':
        return this.#dom.getBoxModel((params ?? {}) as GetBoxModelParams);

      case 'CSS.enable':
        return this.#css.enable();
      case 'CSS.disable':
        return this.#css.disable();
      case 'CSS.getComputedStyleForNode':
        return this.#css.getComputedStyleForNode(
          (params ?? {}) as unknown as GetComputedStyleForNodeParams,
        );
      case 'CSS.getMatchedStylesForNode':
        return await this.#css.getMatchedStylesForNode(
          (params ?? {}) as unknown as GetMatchedStylesForNodeParams,
        );
      case 'CSS.createStyleSheet':
        return this.#css.createStyleSheet(
          params as CreateStyleSheetParams | undefined,
        );
      case 'CSS.setStyleSheetText':
        return await this.#css.setStyleSheetText(
          (params ?? {}) as unknown as SetStyleSheetTextParams,
        );
      case 'CSS.setStyleTexts':
        return await this.#css.setStyleTexts(
          (params ?? {}) as unknown as SetStyleTextsParams,
        );

      case 'Overlay.enable':
        return this.#overlay.enable();
      case 'Overlay.disable':
        return this.#overlay.disable();
      case 'Overlay.highlightNode':
        return this.#overlay.highlightNode(
          (params ?? {}) as unknown as HighlightNodeParams,
        );
      case 'Overlay.hideHighlight':
        return this.#overlay.hideHighlight();

      case 'Page.enable':
        return this.#page.enable();
      case 'Page.disable':
        return this.#page.disable();
      case 'Page.captureScreenshot':
        return await this.#page.captureScreenshot(
          params as CaptureScreenshotParams | undefined,
        );

      default:
        throw new CDPProtocolError(`'${method}' wasn't found`, -32601);
    }
  }

  /**
   * Dispatches a JSON-RPC CDP request message (serialized string or parsed object)
   * and returns the matching JSON-RPC response in the same representation.
   */
  handleMessage(message: string): Promise<string>;
  handleMessage(message: CDPRequestMessage): Promise<CDPResponseMessage>;
  async handleMessage(
    message: string | CDPRequestMessage,
  ): Promise<string | CDPResponseMessage> {
    const isString = typeof message === 'string';
    let request: CDPRequestMessage;

    if (isString) {
      try {
        request = JSON.parse(message) as CDPRequestMessage;
      } catch {
        const errorResponse: CDPResponseMessage = {
          id: 0,
          error: {
            code: -32700,
            message: 'Parse error',
          },
        };
        const serialized = JSON.stringify(errorResponse);
        this.#emitMessage(serialized);
        return serialized;
      }
    } else {
      request = message;
    }

    if (
      !request
      || typeof request !== 'object'
      || typeof request.method !== 'string'
    ) {
      const errorResponse: CDPResponseMessage = {
        id: typeof request?.id === 'number' ? request.id : 0,
        error: {
          code: -32600,
          message: 'Invalid Request',
        },
        ...(request?.sessionId !== undefined
          ? { sessionId: request.sessionId }
          : {}),
      };
      if (isString || this.#messageListeners.size > 0) {
        const serialized = JSON.stringify(errorResponse);
        this.#emitMessage(serialized);
        if (isString) {
          return serialized;
        }
      }
      return errorResponse;
    }

    let response: CDPResponseMessage;
    try {
      const result = await this.send(request.method, request.params);
      response = {
        id: request.id,
        result,
        ...(request.sessionId !== undefined
          ? { sessionId: request.sessionId }
          : {}),
      };
    } catch (err) {
      const code = err instanceof CDPProtocolError ? err.code : -32000;
      const errorMessage = err instanceof Error ? err.message : String(err);
      response = {
        id: request.id,
        error: {
          code,
          message: errorMessage,
        },
        ...(request.sessionId !== undefined
          ? { sessionId: request.sessionId }
          : {}),
      };
    }

    if (isString || this.#messageListeners.size > 0) {
      const serialized = JSON.stringify(response);
      this.#emitMessage(serialized);
      if (isString) {
        return serialized;
      }
    }

    return response;
  }

  /**
   * Alias for {@link LynxCDPSession.handleMessage}.
   */
  dispatchMessage(message: string): Promise<string>;
  dispatchMessage(message: CDPRequestMessage): Promise<CDPResponseMessage>;
  dispatchMessage(
    message: string | CDPRequestMessage,
  ): Promise<string | CDPResponseMessage> {
    if (typeof message === 'string') {
      return this.handleMessage(message);
    }
    return this.handleMessage(message);
  }

  /**
   * Subscribes to a typed CDP event emitted by this session.
   *
   * @returns An unsubscribe function that removes the listener.
   */
  on<E extends keyof CDPEventMap>(
    event: E,
    listener: (params: CDPEventMap[E]) => void,
  ): () => void {
    let listeners = this.#eventListeners.get(event);
    if (!listeners) {
      listeners = new Set();
      this.#eventListeners.set(event, listeners);
    }
    listeners.add(listener as (params: unknown) => void);
    return () => {
      this.off(event, listener);
    };
  }

  /**
   * Unsubscribes a previously registered CDP event listener.
   */
  off<E extends keyof CDPEventMap>(
    event: E,
    listener: (params: CDPEventMap[E]) => void,
  ): void {
    const listeners = this.#eventListeners.get(event);
    if (!listeners) {
      return;
    }
    listeners.delete(listener as (params: unknown) => void);
    if (listeners.size === 0) {
      this.#eventListeners.delete(event);
    }
  }

  /**
   * Subscribes to raw JSON-RPC messages (both command responses from
   * `handleMessage` and CDP event notifications) emitted by this session.
   *
   * @returns An unsubscribe function that removes the listener.
   */
  onMessage(listener: (rawJsonMessage: string) => void): () => void {
    this.#messageListeners.add(listener);
    return () => {
      this.#messageListeners.delete(listener);
    };
  }

  /**
   * Whether this CDP session has been disposed.
   */
  get isDisposed(): boolean {
    return this.#disposed;
  }

  /**
   * Disposes all domain controllers, stops active observers and media streams,
   * and clears all registered listeners.
   */
  dispose(): void {
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;
    this.#overlay.dispose();
    this.#css.dispose();
    this.#page.dispose();
    this.#dom.dispose();
    this.#eventListeners.clear();
    this.#messageListeners.clear();
  }

  #emitEvent<E extends keyof CDPEventMap>(
    event: E,
    params: CDPEventMap[E],
  ): void {
    if (this.#disposed) {
      return;
    }

    const listeners = this.#eventListeners.get(event);
    if (listeners) {
      for (const listener of Array.from(listeners)) {
        listener(params);
      }
    }

    if (this.#messageListeners.size > 0) {
      const payload: CDPEventMessage<E> = {
        method: event,
        params,
      };
      this.#emitMessage(JSON.stringify(payload));
    }
  }

  #emitMessage(rawJsonMessage: string): void {
    for (const listener of Array.from(this.#messageListeners)) {
      listener(rawJsonMessage);
    }
  }
}
