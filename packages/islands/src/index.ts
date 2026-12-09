// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/**
 * Host and renderer contracts for embedding UI from one Lynx DSL in another.
 * Host adapters prepare an external entry on the background thread and mount
 * its renderer on the main thread. Each renderer owns its container contents.
 * @packageDocumentation
 */
export {
  allocateIslandInstanceId,
  initializeIslandBackground,
  registerIslandEventListener,
} from './background.js';
export type { IslandEvent, IslandEventValue } from './background.js';
export { emitIslandEvent } from './emit-island-event.js';
export type { IslandEventCallback } from './emit-island-event.js';
export { requestIslandBundle } from './bundle.js';
export { mountIsland } from './main.js';
export { registerInlineIsland } from './inline.js';
export type {
  IslandBackgroundContext,
  IslandModule,
  IslandRenderContext,
  IslandRenderer,
} from './main.js';
export type { IslandEntry } from './entry.js';
