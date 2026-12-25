// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { bindScope } from './bts/runtime.js';
import { resolveCurrentHostScope } from './bts/scope.js';
import type { BTSPageRuntime } from './common/types.js';

export type {
  BTSEventHandler,
  BTSPageRuntime,
  BTSReloadOptions,
  BTSUpdateOptions,
  CreatedPipelineOptions,
  CreatePipelineOptions,
  LynxSystemInfo,
  PipelineOptions,
  Unsubscribe,
} from './common/types.js';

/**
 * Bind the BTS runtime to the page currently bootstrapping in the host environment
 * and return a page-scoped runtime handle isolated from subsequent `LynxGroup` page loads.
 * Call `bindPage()` synchronously during page bootstrap and retain the returned
 * `BTSPageRuntime` handle for all subsequent asynchronous work on that page.
 * Repeated binding to the same App returns the same handle, including its destruction
 * state. Binding captures the initial baseline and `GlobalProps`, and tracks
 * reload, `GlobalProps` updates, and destruction; other channels attach lazily on use.
 * Binding alone does not claim the raw event handler.
 * Throws when the host provides no BTS App; it does not create a page.
 */
export function bindPage(): BTSPageRuntime {
  return bindScope(resolveCurrentHostScope());
}
