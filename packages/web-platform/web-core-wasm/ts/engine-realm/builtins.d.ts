// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The module `scripts/build-programs.ts` writes for each card program from
// `ts/builtins/bundles.json`: every built-in of the program's
// layers, imported in the order of `bundles.json`.

declare module 'web-core-wasm:builtins' {
  /** Each built-in module's namespace, by engine name. */
  export const modules: Readonly<Record<string, Record<string, unknown>>>;
  /** Each bundle of the program, with the engine names of its modules, in evaluation order. */
  export const bundles: Readonly<Record<string, readonly string[]>>;
}

// The shared modules this package's own replacements of them import from.

declare module 'web-core-wasm:diagnostics' {
  export function printable(value: unknown): string;
  export function reportError(
    error?: unknown,
    options?: { level?: string },
  ): void;
}
