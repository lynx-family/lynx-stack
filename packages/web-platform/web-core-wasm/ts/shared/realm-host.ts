// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The members of a card's host (`WebCoreWasmNative` of
// `@lynx-js/web-core-wasm-builtins`) that need no engine: URL resolution and
// the synchronous load of a function body.
// `ts/engine-realm/host/host.ts` makes its members of them, one set per card.
//
// A synchronous load is answered from the function bodies the realm's side
// already holds (no thread waits on another), and
// a body is compiled over the parameter list the realm names (`compile`), named
// by its URL through `sourceURL` so a stack frame shows it.

import type { LoadedModuleSource } from '@lynx-js/web-core-wasm-builtins';

/** `resolveUrl`: `url` resolved against the page's base URL, as web-core resolves what a card fetches. */
export function resolveUrl(url: string, base: string): string {
  if (!URL.canParse(url, base)) {
    throw new TypeError(
      `web-core-wasm-internal:host.resolveUrl: \`${url}\` does not resolve against \`${base}\``,
    );
  }
  return new URL(url, base).href;
}

function isJson(url: string): boolean {
  return new URL(url).pathname.endsWith('.json');
}

/** Makes the function of `parameters`, a list as text, whose body is `body`. */
export type CompileBody = (parameters: string, body: string) => unknown;

/** What one realm's module loads are answered from. */
export interface ModuleSources {
  compile: CompileBody;
  /** The page's base URL, which a relative URL resolves against. */
  base(): string;
  /** The function body an installed container has at an absolute URL. */
  body(url: string): string | undefined;
}

/**
 * `loadModuleSync` over what the realm's side holds: the function body at `url`,
 * compiled with `parameters`, or parsed when the URL that answered names a
 * JSON file.
 */
export function loadModuleSync(
  url: string,
  parameters: string,
  sources: ModuleSources,
): LoadedModuleSource {
  const resolved = resolveUrl(url, sources.base());
  const text = sources.body(resolved);
  if (text === undefined) {
    throw new Error(
      `web-core-wasm-internal:host.loadModuleSync: \`${resolved}\` is no section of a container this view has, and this runtime loads nothing synchronously from the network`,
    );
  }
  if (isJson(resolved)) {
    return { url: resolved, kind: 'json', value: JSON.parse(text) as unknown };
  }
  const value = sources.compile(
    parameters,
    `${text}\n//# sourceURL=${resolved}`,
  );
  return { url: resolved, kind: 'commonjs', value };
}
