// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/**
 * Host and renderer contracts for rendering inline and external islands across Lynx DSLs.
 * Host adapters prepare an island entry on the background thread and mount
 * its renderer on the main thread. Each renderer owns its container contents.
 * @packageDocumentation
 */
export { initializeIslandBackground } from './background.js';
export { requestIslandBundle } from './bundle.js';
export { mountIsland } from './main.js';
export type { IslandModule, IslandRenderer } from './main.js';
