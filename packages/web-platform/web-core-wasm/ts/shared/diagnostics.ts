// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The diagnostics of the main-thread script realm. The `console` of
// `ts/builtins/diagnostics.ts` joins its arguments into one string because its
// host member takes text. The card's `console` is that of the Worker its script
// runs in, so an argument reaches it as the value the card passed.
//
// `reportError` is the built-in's.

import {
  createDiagnostics,
  type Diagnostics,
} from '../builtins/diagnostics.ts';
import type { WebCoreWasmNative } from '../builtins/native.ts';

/** `console` is the Worker's, which the built-ins and every card body read at the call. */
export function createWorkerDiagnostics(
  host: Pick<WebCoreWasmNative, 'logScriptMessage' | 'reportScriptError'>,
  console: Console,
): { reportError: Diagnostics['reportError']; console: Console } {
  return { reportError: createDiagnostics(host).reportError, console };
}
