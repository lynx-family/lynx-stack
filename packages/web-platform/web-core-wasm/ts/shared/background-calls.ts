// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What the main-thread script realm and the page exchange for the card's
// background thread. Types alone, for the built-ins, which know no page.
//
// The background script runs in web-core's Worker, and the page has the other
// end of its RPC (`ts/runtime/background-thread.ts`). The realm is in the
// engine's Worker, so both directions are messages (`ts/runtime/protocol.ts`).
// The built-ins reach `BackgroundCalls` through the host member
// `background()`, and the page makes each call. What the page asks of the realm
// for the background script has its queries and commands defined here.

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
  dispatchIntersectionObserverEvent(
    observerId: number,
    callbackId: number,
    entry: IntersectionObserverPayload,
  ): void;
  /** The i18n resource the last look-up or update found, `undefined` for none. */
  dispatchI18nResource(resource: unknown): void;
}

/** What a node query selects: `type` is web-core's `IdentifierType`. */
export interface NodeSelectToken {
  type: number;
  identifier: string;
  component_id: string;
  first_only: boolean;
  root_unique_id: number | undefined;
}

export type QueryOperation =
  | 'fields'
  | 'path'
  | 'setNativeProps'
  | 'invoke'
  | 'animate';

/**
 * The `params` of an `animate` node query: web-core's
 * `ElementAnimationOptions`, the four arguments lynx-core's element hands
 * its native element's `animate(operation, id, keyframes?, timingOptions?)`.
 */
export interface ElementAnimationRequest {
  operation: number;
  id: string;
  keyframes?: unknown;
  timingOptions?: unknown;
}

export interface NodeQueryRequest {
  operation: QueryOperation;
  token: NodeSelectToken;
  params: unknown;
}

export interface QueryStatus {
  code: number;
  data: unknown;
}

export interface QueryNode {
  unique_id?: number;
  [field: string]: unknown;
}

/** A side's margin: a number of pixels, or web-core's `"<n>px"`/`"<n>%"`. */
export interface IntersectionObserverMargins {
  left?: number | string;
  right?: number | string;
  top?: number | string;
  bottom?: number | string;
}

export interface IntersectionObserverOptions {
  thresholds?: number[];
  initialRatio?: number;
  observeAll?: boolean;
}

export interface IntersectionObserverRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** What an observer's callback receives: web-core's entry. */
export interface IntersectionObserverPayload {
  relativeRect: IntersectionObserverRect;
  boundingClientRect: IntersectionObserverRect;
  intersectionRect: IntersectionObserverRect;
  intersectionRatio: number;
  isIntersecting: boolean;
  time: number;
  observerId: string;
}

/** One call of the background's `IntersectionObserverModule`: web-core's command. */
export type IntersectionObserverCommand =
  | {
    type: 'create';
    observerId: number;
    componentId: string;
    options: IntersectionObserverOptions;
  }
  | {
    type: 'relativeTo';
    observerId: number;
    selector: string;
    margins: IntersectionObserverMargins;
  }
  | {
    type: 'relativeToViewport' | 'relativeToScreen';
    observerId: number;
    margins: IntersectionObserverMargins;
  }
  | {
    type: 'observe';
    observerId: number;
    selector: string;
    callbackId: number;
  }
  | { type: 'disconnect'; observerId: number };
