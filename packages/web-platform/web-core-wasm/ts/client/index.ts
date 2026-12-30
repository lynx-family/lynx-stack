// Copyright 2023 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Derived from `packages/web-platform/web-core`,
// `ts/client/index.ts`.
//
// The `./client` entry: importing it defines `LynxViewElement` and inserts its
// document-level rules, as importing `@lynx-js/web-core/client` does. The
// exported names are those of web-core's `ts/client/index.ts`, but for
// those of `@lynx-js/web-elements`, which that one re-exports: a view here is
// drawn with plain elements and defines no element but its own. `addEngineFont`
// is exported here alone.
// What differs is recorded in `docs/lynx-view-compat.md`.
//
// The runtime (`ts/runtime/`) is imported dynamically after the element is
// defined, as web-core's element imports its instance module
// (`LynxView.ts:23-27`): a view connected before it arrives waits for its
// factory. The engine's Worker is started here and not there, so that it loads
// beside the runtime (`ts/runtime/engine-worker.ts`).

import './lynx-view.js';
import { startEngineWorker } from '../runtime/engine-worker.js';
import { installLynxViewDocumentStyle } from './document-style.js';

installLynxViewDocumentStyle();
startEngineWorker();
void import(
  /* webpackChunkName: "web-core-wasm-runtime" */ '../runtime/index.js'
);

export { addEngineFont } from '../runtime/fonts.js';
export type { LynxViewElement } from './lynx-view.js';
export type {
  LynxFetchEvent,
  LynxFetchEventInit,
} from '@lynx-js/web-core/decode-worker/client';
export type {
  LynxGroupScope,
  MainThreadModule,
  NativeModuleContext,
  NativeModuleEventHandler,
  NativeModuleInitData,
  NativeModulesInitData,
  NativeModulesMap,
} from './types.js';
