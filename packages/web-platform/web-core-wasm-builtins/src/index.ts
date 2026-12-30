// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The built-ins of a card's main-thread script, for the runtime that makes the
// realm of a card. Each `create…` function makes the state of one card.
//
// `record.ts` has an entry of its own (`./record`) and is not exported here: a
// program that only reads records must not get the Element PAPI with it.

export { createAbort } from './abort.js';
export { createAnimationFrames } from './animation-frame.js';
export type { BackgroundCalls } from './background-calls.js';
export { createCrossThreadContexts } from './cross-thread-context.js';
export { createDiagnostics, type Diagnostics } from './diagnostics.js';
export { createElementPapi } from './element-papi.js';
export { createEventTargets } from './event-target.js';
export { createFrameBoot } from './frame-boot.js';
export { createRealmFutures } from './future.js';
export {
  createMainThreadRuntime,
  type MainThreadRuntime,
} from './main-thread-runtime.js';
export type { LoadedModuleSource, WebCoreWasmNative } from './native.js';
export { createRealmTimers } from './timers.js';
