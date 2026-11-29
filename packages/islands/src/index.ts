// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/**
 * Host and renderer contracts for embedding UI from one Lynx DSL in another.
 * Host adapters prepare an external entry on the background thread and mount
 * its renderer on the main thread. Each renderer owns its container contents.
 * @packageDocumentation
 */
export { prepareIsland } from './background.js';
export { mountIsland } from './main.js';
export type { IslandModule, IslandRenderer } from './main.js';
