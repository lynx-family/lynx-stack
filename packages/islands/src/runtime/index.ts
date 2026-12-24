// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/** Per-mount script runtimes for island producers. @packageDocumentation */
export { createBackgroundIsland } from './bts.js';
export { createIsland } from './mts.js';
export type { IslandRenderer, IslandRenderContext } from '../main.js';
export type { IslandEvent } from '../background.js';
