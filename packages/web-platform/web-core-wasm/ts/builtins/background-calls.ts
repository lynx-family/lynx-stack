// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What the main-thread script realm and the card's background thread exchange.
// Types alone, for the built-ins, which know neither the Worker nor its RPC.
//
// The built-ins reach `BackgroundCalls` through the host member `background()`.
// `BackgroundRequests` is the other direction: what the background script asks of
// the realm. The answers have the shapes of web-core's handlers, whose background
// Worker reads them.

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
  /** The i18n resource a look-up or an update found. */
  dispatchI18nResource(resource: unknown): void;
  dispatchIntersectionObserverEvent(
    observerId: number,
    callbackId: number,
    entry: IntersectionObserverPayload,
  ): void;
}

/** What a query of the background script selects, as lynx-core names it. */
export interface NodeSelection {
  /** web-core's `IdentifierType`: 0 for a CSS selector, 1 for a legacy React ref, 2 for a unique id. */
  type: number;
  identifier: string;
  /** The component the selector is looked up in, empty for the page. */
  componentId: string;
  firstOnly: boolean;
  /** The element the selector is looked up in, which goes before the component. */
  rootUniqueId: number | undefined;
}

/** A call of an element `lynx.getElementById` answers: web-core's `triggerElementMethod`. */
export type ElementMethodCall =
  | [
    method: 'animate',
    selector: string,
    options: {
      /** web-core's `AnimationOperation`. */
      operation: number;
      id: string;
      keyframes?: Iterable<Record<string, unknown>> | Record<string, unknown>;
      timingOptions?: Record<string, unknown>;
    },
  ]
  | [
    method: 'setProperty',
    selector: string,
    properties: Record<string, string | null | undefined>,
  ];

/** A side's margin: a number of pixels, or a text with `px` or `%`. */
export interface IntersectionObserverMargins {
  left?: number | string;
  right?: number | string;
  top?: number | string;
  bottom?: number | string;
}

export interface IntersectionObserverRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** What the callback of an observer is given. */
export interface IntersectionObserverPayload {
  relativeRect: IntersectionObserverRect;
  boundingClientRect: IntersectionObserverRect;
  intersectionRect: IntersectionObserverRect;
  intersectionRatio: number;
  isIntersecting: boolean;
  time: number;
  observerId: string;
}

/** One call of the background's `IntersectionObserverModule`. */
export type IntersectionObserverCommand =
  | {
    type: 'create';
    observerId: number;
    componentId: string;
    options: {
      thresholds?: number[];
      initialRatio?: number;
      observeAll?: boolean;
    };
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

/** What the background script asks of the main-thread script realm. */
export interface BackgroundRequests {
  /** Calls the global function `name` of the card; a message on the console when there is none. */
  callLepusMethod(name: string, data: unknown): unknown;
  /** An event of the background script's `lynx.getCoreContext()`. */
  receiveContextEvent(event: ContextMessage): void;
  getFields(nodes: NodeSelection, fields: string[]): {
    data: Record<string, unknown> | Record<string, unknown>[] | null;
    status: { code: number; data: string };
  };
  getPathInfo(nodes: NodeSelection): {
    code: number;
    data: { path: Record<string, unknown>[] } | undefined;
  };
  invokeUIMethod(
    node: NodeSelection,
    method: string,
    params: unknown,
  ): Promise<{ code: number; data?: unknown }>;
  setNativeProps(nodes: NodeSelection, props: Record<string, unknown>): void;
  triggerElementMethod(...call: ElementMethodCall): void;
  /** The component id of the last match, in a list, which is empty for no match. */
  selectComponent(
    componentId: string,
    idSelector: string,
    single: boolean,
  ): (string | undefined)[];
  /** Dispatches an event on the element of a component. */
  triggerComponentEvent(
    name: string,
    params: {
      componentId: string;
      eventOption: { bubbles?: boolean };
      eventDetail: unknown;
    },
  ): void;
  intersectionObserverCommand(command: IntersectionObserverCommand): void;
  /** Runs the main-thread root of an installed container once, by the URL the card gave. */
  evaluateComponent(url: string): void;
}
