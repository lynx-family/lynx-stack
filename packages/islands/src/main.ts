// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { ElementRef } from '@lynx-js/type-element-api';

import type { IslandEvent } from './background.js';
import { loadInlineIsland } from './inline.js';

/** The main-thread exports provided by an island in any Lynx DSL. @public */
export interface IslandModule<Props> {
  /** Create an independent renderer for each mounted container. */
  create(): IslandRenderer<Props>;
}

/**
 * Native mount handles and host event emitter supplied by the runtime
 * on the main thread. Handles belong to the current page and must not be sent
 * to the background thread.
 * @public
 */
export interface IslandRenderContext {
  /** The current host page. The producer must not replace or dispose it. */
  readonly page: ElementRef;
  /** The current page's unique ID for page-owned Element PAPI creation. */
  readonly pageId: number;
  /** The resolved host container. The producer owns only its rendered children. */
  readonly container: ElementRef;
  /**
   * Emit a JSON-serializable business event to the host's `onEvent` handler and
   * resolve with the JSON-serializable value returned (or resolved) by `onEvent`,
   * or `undefined` when the host has no `onEvent` handler or returns nothing.
   * Callers that only need a one-way notification can ignore the returned Promise.
   */
  readonly emit: {
    <Result = unknown>(
      this: void,
      event: IslandEvent & Readonly<Record<string, unknown>>,
    ): Promise<Result | undefined>;
    <Result = unknown>(
      this: void,
      event: IslandEvent,
    ): Promise<Result | undefined>;
  };
}

/** Main-thread lifecycle of one mounted island. @public */
export interface IslandRenderer<Props> {
  /** Mount native nodes into the resolved host container using the initial props. */
  render(context: IslandRenderContext, props: Props): void;
  /** Start interactions once per mounted instance with the latest props after background initialization. */
  onBackgroundReady?(props: Props): void;
  /** Apply the latest serializable props to the mounted nodes. */
  update(props: Props): void;
  /** Release the instance's nodes and listeners, including after a partial mount. */
  dispose(): void;
}

const moduleBundles = new Map<string, Map<string, IslandModule<unknown>>>();
const noopEmit = <Result = unknown>(): Promise<Result | undefined> =>
  Promise.resolve(undefined);

/**
 * Mount an independent renderer into an existing native view on the main thread.
 * The host adapter signals background readiness and forwards prop updates and disposal
 * to the returned instance. Pass `emit` to forward producer events to the host's
 * `onEvent` handler and optionally resolve with its return value.
 * Use `'default'` as the bundle name for a resource compiled with this runtime.
 * @public
 */
export function mountIsland<Props>(
  bundleName: string,
  name: string,
  container: ElementRef,
  props: Props,
  emit?: (this: void, event: IslandEvent) => unknown,
): IslandRenderer<Props> {
  if (bundleName === 'default') {
    const module = loadInlineIsland(name) as IslandModule<Props> | undefined;
    if (typeof module?.create !== 'function') {
      throw new Error(
        `Inline island "${name}" must export create() from its main script`,
      );
    }
    return mountModule(module, container, props, emit);
  }
  let modules = moduleBundles.get(bundleName);
  if (!modules) {
    modules = new Map();
    moduleBundles.set(bundleName, modules);
  }
  let module = modules.get(name);
  if (!module) {
    const section = name + '__main-thread';
    const loaded = lynx.loadScript<IslandModule<unknown>>(section, {
      bundleName,
    });
    if (typeof loaded?.create !== 'function') {
      throw new Error(
        `Island "${name}" in ${bundleName} must export create() from its main script`,
      );
    }
    if (
      typeof __LoadStyleSheet === 'function'
      && typeof __AdoptStyleSheet === 'function'
    ) {
      const sheet = __LoadStyleSheet(name + ':CSS', bundleName);
      if (sheet != null) __AdoptStyleSheet(sheet);
    }
    modules.set(name, loaded);
    module = loaded;
  }
  return mountModule(module, container, props, emit);
}

function mountModule<Props>(
  module: IslandModule<Props>,
  container: ElementRef,
  props: Props,
  emit?: (this: void, event: IslandEvent) => unknown,
): IslandRenderer<Props> {
  const renderer = module.create();
  try {
    // A page reload can replace the page while the island module stays cached.
    const page = __GetPageElement() as ElementRef | undefined;
    if (!page) throw new Error('Cannot mount an island without a host page');
    if (!container) {
      throw new Error('Cannot mount an island without a container');
    }
    const emitEvent: IslandRenderContext['emit'] = emit
      ? <Result = unknown>(event: IslandEvent): Promise<Result | undefined> =>
        Promise.resolve(
          emit(event) as Result | PromiseLike<Result> | undefined,
        )
      : noopEmit;
    renderer.render({
      page,
      pageId: __GetElementUniqueID(page),
      container,
      emit: emitEvent,
    }, props);
  } catch (error) {
    try {
      renderer.dispose();
    } catch (cleanupError) {
      lynx.reportError(
        cleanupError instanceof Error ? cleanupError : String(cleanupError),
      );
    }
    throw error;
  }
  return renderer;
}
