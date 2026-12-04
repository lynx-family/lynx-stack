// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { ElementRef } from '@lynx-js/type-element-api';

import { loadInlineIsland } from './inline.js';

/** The main-thread exports provided by an island in any Lynx DSL. @public */
export interface IslandModule<Props> {
  /** Create an independent renderer for each mounted container. */
  create(): IslandRenderer<Props>;
}

/**
 * Native mount handles supplied by the runtime on the main thread.
 * Handles belong to the current page and must not be sent to the background thread.
 * @public
 */
export interface IslandRenderContext {
  /** The current host page. The producer must not replace or dispose it. */
  readonly page: ElementRef;
  /** The current page's unique ID for page-owned Element PAPI creation. */
  readonly pageId: number;
  /** The resolved host container. The producer owns only its rendered children. */
  readonly container: ElementRef;
}

/**
 * Background-ready mount metadata supplied to `onBackgroundReady` once the
 * background section is initialized and the host background listener is active.
 * @public
 */
export interface IslandBackgroundContext {
  /**
   * Stable identifier for this mounted island instance on the background thread.
   * Forward it to the producer's background script to emit business events directly
   * with `emitIslandEvent(instanceId, event)`.
   */
  readonly instanceId: string;
}

/** Main-thread lifecycle of one mounted island. @public */
export interface IslandRenderer<Props> {
  /** Mount native nodes into the resolved host container using the initial props. */
  render(context: IslandRenderContext, props: Props): void;
  /** Start interactions once the background section is initialized and the renderer is mounted. Called once per instance with its latest props and background mount context. */
  onBackgroundReady?(props: Props, context: IslandBackgroundContext): void;
  /** Apply the latest serializable props to the mounted nodes. */
  update(props: Props): void;
  /** Release the instance's nodes and listeners, including after a partial mount. */
  dispose(): void;
}

const moduleBundles = new Map<string, Map<string, IslandModule<unknown>>>();

/**
 * Mount an independent renderer into an existing native view on the main thread.
 * The host adapter signals background readiness and forwards prop updates and disposal
 * to the returned instance.
 * Use `'default'` as the bundle name for a resource compiled with this runtime.
 * @public
 */
export function mountIsland<Props>(
  bundleName: string,
  name: string,
  container: ElementRef,
  props: Props,
): IslandRenderer<Props> {
  if (bundleName === 'default') {
    const module = loadInlineIsland(name) as IslandModule<Props> | undefined;
    if (typeof module?.create !== 'function') {
      throw new Error(
        `Inline island "${name}" must export create() from its main script`,
      );
    }
    return mountModule(module, container, props);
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
  return mountModule(module, container, props);
}

function mountModule<Props>(
  module: IslandModule<Props>,
  container: ElementRef,
  props: Props,
): IslandRenderer<Props> {
  const renderer = module.create();
  try {
    // A page reload can replace the page while the island module stays cached.
    const page = __GetPageElement() as ElementRef | undefined;
    if (!page) throw new Error('Cannot mount an island without a host page');
    if (!container) {
      throw new Error('Cannot mount an island without a container');
    }
    renderer.render({
      page,
      pageId: __GetElementUniqueID(page),
      container,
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
