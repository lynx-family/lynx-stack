// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/**
 * Shared TypeScript types for `@lynx-js/lynx-runtime`.
 *
 * @remarks
 * **Preview (`0.0.x`):** This package is in early preview prior to formal RFC
 * stabilization and does not yet guarantee public API stability across `0.x` releases.
 *
 * This root entry exports shared TypeScript types only. For runtime APIs, use
 * the thread-specific entry points:
 *
 * - `@lynx-js/lynx-runtime/mts` — main-thread (MTS) page lifecycle, flush
 *   submission, host services, and peer messaging.
 * - `@lynx-js/lynx-runtime/bts` — background-thread (BTS) page binding and
 *   {@link BTSPageRuntime} handle.
 *
 * In dual-thread shared modules, guard `/mts` and `/bts` runtime calls behind
 * compile-time thread constants (such as `__LEPUS__` and `__JS__`) so bundler
 * dead-code elimination strips cross-thread imports.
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
  MTSFlushContext,
  MTSFlushOptions,
  MTSReloadOptions,
  MTSRenderOptions,
  MTSUpdateOptions,
  PipelineOptions,
  Unsubscribe,
} from './common/types.js';
