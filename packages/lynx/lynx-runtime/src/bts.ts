// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/**
 * Background-thread (BTS) host runtime primitives for `@lynx-js/lynx-runtime`.
 *
 * @remarks
 * Call {@link bindPage} synchronously during page bootstrap to obtain a
 * page-scoped {@link BTSPageRuntime} handle that remains isolated from other
 * pages in a shared `LynxGroup` context.
 *
 * In dual-thread shared modules, guard calls to this entry behind a
 * compile-time background-thread constant (such as `__JS__`) so bundler
 * dead-code elimination strips background-thread imports from the main-thread
 * bundle.
 *
 * @packageDocumentation
 */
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

export { bindPage } from './bts/runtime.js';
