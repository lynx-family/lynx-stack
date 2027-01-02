// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/**
 * Main-thread (MTS) host runtime primitives for `@lynx-js/lynx-runtime`.
 *
 * @remarks
 * Provides page-scoped main-thread bindings for host lifecycle inputs
 * ({@link onRenderPage}, {@link onUpdateData}, {@link onReload},
 * {@link onGlobalPropsChanged}, {@link onDestroy}), synchronous data hooks
 * ({@link setDataProcessor}, {@link setPageDataGetter}), element-tree flush
 * submission ({@link flushElementTree}, {@link requestNextFlush}), host
 * services ({@link getSystemInfo}, {@link createPipeline}, {@link markTiming}),
 * and peer messaging ({@link sendMessage}, {@link onMessage}).
 *
 * In dual-thread shared modules, guard calls to this entry behind a
 * compile-time main-thread constant (such as `__LEPUS__`) so bundler dead-code
 * elimination strips main-thread imports from the background bundle.
 *
 * @packageDocumentation
 */
export type {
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

export {
  getGlobalProps,
  getInitData,
  onGlobalPropsChanged,
  onReload,
  onRenderPage,
  onUpdateData,
  setDataProcessor,
  setPageDataGetter,
} from './mts/data.js';
export { flushElementTree, requestNextFlush } from './mts/flush.js';
export { isDestroyed, onDestroy } from './mts/host.js';
export {
  createPipeline,
  getSystemInfo,
  markTiming,
  onMessage,
  sendMessage,
} from './mts/services.js';
