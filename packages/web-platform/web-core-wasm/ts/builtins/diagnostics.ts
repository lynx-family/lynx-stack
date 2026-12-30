// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The realm's `console` and `reportError`.
//
// The host reports each message for the realm that made the call.
//
// This is the MVP console surface: no formatting directives, no grouping, no
// inspection and no native `alog`.

import type { WebCoreWasmNative } from './native.ts';

/**
 * One value as the text a diagnostic carries: an `Error`'s stack, starting
 * with its `String` form when the stack does not already; a string as it is;
 * anything else as JSON where it has one, or its `String` form otherwise.
 */
export function printable(value: unknown): string {
  if (value instanceof Error) {
    const summary = String(value);
    return value.stack?.includes(summary)
      ? value.stack
      : value.stack
      ? `${summary}\n${value.stack}`
      : summary;
  }
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

export type Diagnostics = ReturnType<typeof createDiagnostics>;

/** Makes the `console` and the `reportError` of one card. */
export function createDiagnostics(
  { logScriptMessage, reportScriptError }: Pick<
    WebCoreWasmNative,
    'logScriptMessage' | 'reportScriptError'
  >,
) {
  /**
   * The five console methods. Each joins its arguments' printable forms with
   * spaces and hands them to the host under its own name as the level.
   */
  const console = Object.fromEntries(
    ['log', 'info', 'debug', 'warn', 'error'].map(
      level => [
        level,
        (...args: unknown[]) =>
          logScriptMessage(level, args.map(printable).join(' ')),
      ],
    ),
  );

  /**
   * `lynx.reportError(error, {level})`: reports `error`, the value itself, to
   * the page as a diagnostic at the level lynx-core accepts it at, spelled as the console
   * method would spell it — `'warning'` is `"warn"`, `'fatal'` is `"fatal"`,
   * and `'error'`, a level lynx-core does not know and no level at all are
   * `"error"`.
   *
   * A diagnostic and nothing more: it throws nothing into its caller, reaches
   * no `error` event and ends nothing, `"fatal"` included.
   */
  function reportError(
    error?: unknown,
    options?: { level?: string },
  ): void {
    const level = options?.level;
    reportScriptError(
      level === 'warning' ? 'warn' : level === 'fatal' ? 'fatal' : 'error',
      error,
    );
  }

  return {
    console,
    reportError,
  };
}
