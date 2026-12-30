// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The `lynx.reportError` and `_ReportError` of a card. The card's `console` is
// the Worker's own.

import type { WebCoreWasmNative } from './native.js';

export type Diagnostics = ReturnType<typeof createDiagnostics>;

/** Makes the `reportError` of one card. */
export function createDiagnostics(
  { reportScriptError }: Pick<WebCoreWasmNative, 'reportScriptError'>,
) {
  /**
   * `lynx.reportError(error, {level})`: reports `error`, the value itself, to
   * the page as a diagnostic: `'warning'` as `"warn"`, and `'error'` or no
   * level at all as `"error"`.
   *
   * A diagnostic and nothing more: it throws nothing into its caller, reaches
   * no `error` event and ends nothing.
   */
  function reportError(
    error?: unknown,
    options?: { level?: string },
  ): void {
    reportScriptError(options?.level === 'warning' ? 'warn' : 'error', error);
  }

  return { reportError };
}
