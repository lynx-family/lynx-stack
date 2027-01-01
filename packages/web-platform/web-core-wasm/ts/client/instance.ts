// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The seam between the `LynxViewElement` element and the runtime that renders a
// card into it.
//
// web-core's element constructs a `LynxViewInstance` (
// `packages/web-platform/web-core/ts/client/mainthread/LynxViewInstance.ts`)
// with sixteen positional arguments and later calls a handful of its members.
// This package's runtime is the engine in a Worker of the page plus the UI-op
// applier, built separately; the element must not depend on it. So
// the element talks to an interface shaped from exactly what web-core's
// element uses of its instance, and the runtime registers one factory.
//
// The init object carries the values web-core passes by argument, read once
// per instance. `onNativeModulesCall`, `onNapiModulesCall`,
// `mainThreadModules` and `resolveResource` are not copied:
// web-core's instance reads them from its host each time it needs them, so a
// later assignment on the element takes effect, and this seam keeps that by
// passing the element as `host`. The instance is told of an assignment of
// `mainThreadModules`, which it loads ahead of their use.
//
// The factory may be registered after views are connected: the element's
// render waits for it, as web-core's render waits for its dynamic import of
// the instance module.

import type { InspectedCard } from '../shared/inspected-card.js';
import type { LynxViewElement } from './lynx-view.js';
import type {
  BrowserConfig,
  Cloneable,
  I18nResourceTranslationOptions,
  InitI18nResources,
  LynxGroupScope,
  NapiModulesMap,
  NativeModulesInitData,
  NativeModulesMap,
} from './types.js';

/** What a view hands its runtime when it renders a card. */
export interface LynxViewInstanceInit {
  /** The `LynxViewElement`. Read its live hooks (`onNativeModulesCall`, `onNapiModulesCall`, `mainThreadModules`, `resolveResource`) from here. */
  host: LynxViewElement;
  /** The element's open shadow root, which the runtime fills. */
  shadowRoot: ShadowRoot;
  /** The card's entry bundle. */
  url: string;
  initData: Cloneable;
  globalProps: Cloneable;
  lynxGroupId: number | undefined;
  lynxGroupScope: LynxGroupScope;
  nativeModulesMap: NativeModulesMap | undefined;
  nativeModulesInitData: NativeModulesInitData | undefined;
  napiModulesMap: NapiModulesMap | undefined;
  initI18nResources: InitI18nResources;
  transformVW: boolean;
  transformVH: boolean;
  transformREM: boolean;
  transformSP: boolean;
  mouseDragScroll: boolean;
  browserConfig: BrowserConfig | undefined;
  isProfiling: boolean;
  /** Whether the element carried the `ssr` attribute; the element has removed it. */
  ssr: boolean;
}

/** One rendered card, owned by one `LynxViewElement` until it is disposed. */
export interface LynxViewInstance {
  /** Replaces the card's data; resolves once the card has processed it. */
  updateData(data: Cloneable, processorName?: string): Promise<void>;
  updateGlobalProps(data: Cloneable): Promise<void>;
  sendGlobalEvent(eventName: string, params: Cloneable[]): void;
  sendDevtoolEvent(type: string, data: string): void;
  sendNativeModuleEvent(moduleName: string, data: unknown): void;
  /** The element's `mainThreadModules` was assigned. */
  setMainThreadModules(): void;
  /** Whether a drag of the mouse scrolls as a finger's does. */
  setMouseDragScroll(scrolls: boolean): void;
  updateI18nResources(
    data: InitI18nResources,
    options: I18nResourceTranslationOptions,
  ): void;
  /** What an inspector reads and edits the card through; nothing before the card's `load` and once it is over. */
  readonly inspectedCard: InspectedCard | undefined;
  /** Stops the card, closes it in the engine's Worker and leaves its BTS Worker; the element empties its shadow root afterwards. */
  dispose(): Promise<void>;
}

export type LynxViewInstanceFactory = (
  init: LynxViewInstanceInit,
) => LynxViewInstance | Promise<LynxViewInstance>;

let factory: LynxViewInstanceFactory | undefined;
let waiting: ((factory: LynxViewInstanceFactory) => void)[] = [];

/**
 * Registers the runtime that renders `LynxViewElement` cards. Views that are
 * waiting render with it; a later registration replaces it for later renders.
 */
export function setLynxViewInstanceFactory(
  next: LynxViewInstanceFactory,
): void {
  factory = next;
  const resolves = waiting;
  waiting = [];
  for (const resolve of resolves) resolve(next);
}

/** The registered factory, once there is one. */
export function lynxViewInstanceFactory(): Promise<LynxViewInstanceFactory> {
  if (factory !== undefined) return Promise.resolve(factory);
  return new Promise((resolve) => {
    waiting.push(resolve);
  });
}

/** web-core's `error` event, which a view's shadow root dispatches. */
export function createErrorEvent(
  error: unknown,
  release: string | undefined,
  fileName: string,
): CustomEvent {
  return new CustomEvent('error', {
    detail: {
      sourceMap: { offset: { line: 2, col: 0 } },
      error,
      release,
      fileName,
    },
    bubbles: true,
    cancelable: true,
    composed: true,
  });
}
