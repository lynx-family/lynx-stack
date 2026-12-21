// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { IslandEntry } from './entry.js';

const modules = new Map<
  string,
  { load: () => unknown; value?: unknown; loaded: boolean }
>();

/**
 * Register a thread-local module loader and return its serializable entry.
 * Build adapters register the same ID separately on each thread: the main module
 * exports `create()`, and the background module installs its interaction handlers.
 * Registration and lookup must use the Island runtime bundled with the consumer.
 * Separate bundles can reuse an ID without sharing their loaders or exports.
 * Registration does not evaluate the module.
 * @param id - Stable module identity within the current bundle, shared by both thread builds.
 * @param load - Synchronously evaluate this thread's module and return its exports.
 * @public
 */
export function registerInlineIsland(
  id: string,
  load: () => unknown,
): IslandEntry {
  if (!modules.has(id)) modules.set(id, { load, loaded: false });
  return { name: id };
}

export function loadInlineIsland(id: string): unknown {
  const module = modules.get(id);
  if (!module) {
    throw new Error(`Inline island "${id}" is not registered in this runtime`);
  }
  if (!module.loaded) {
    module.value = module.load();
    module.loaded = true;
  }
  return module.value;
}
