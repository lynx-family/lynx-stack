// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What the main-thread script realm and the card's background thread exchange.
// Types alone, for the built-ins, which know neither the Worker nor its RPC.
//
// The built-ins reach `BackgroundCalls` through the host member `background()`.

/** An event of `lynx.getJSContext()` and of the background's `lynx.getCoreContext()`. */
export interface ContextMessage {
  type: string;
  data?: unknown;
}

/** What the main-thread script realm tells the card's background thread. */
export interface BackgroundCalls {
  /** Starts the background script with the card's processed data; one call. */
  start(initData: unknown, systemInfo: Readonly<Record<string, unknown>>): void;
  publishEvent(handler: string, event: unknown): void;
  publicComponentEvent(
    componentId: string,
    handler: string,
    event: unknown,
  ): void;
  dispatchContextEvent(event: ContextMessage): void;
  sendGlobalEvent(name: string, params: unknown[]): void;
  /** Settles once the background script has taken the data. */
  updateData(data: unknown, processorName: string): Promise<void>;
  updateGlobalProps(props: unknown): void;
  /** The i18n resource the last look-up or update found, `undefined` for none. */
  dispatchI18nResource(resource: unknown): void;
}
