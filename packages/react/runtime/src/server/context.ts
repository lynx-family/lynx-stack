// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
// eslint-disable-next-line n/no-unsupported-features/node-builtins -- Node 22+ is required by lynx-stack.
import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Request-scoped server rendering context exposed via `useInitData()` and
 * `lynx.__initData` / `lynx.__globalProps`.
 *
 * @public
 */
export interface ServerContext {
  /** Initial page data returned by `useInitData()` and `lynx.__initData`. */
  initData: Record<string, unknown>;
  /** Global props exposed on `lynx.__globalProps`. */
  globalProps: Record<string, unknown>;
}

const SERVER_CONTEXT_KEY = Symbol.for('@lynx-js/react:server-context');
const SERVER_GLOBALS_KEY = Symbol.for('@lynx-js/react:server-globals-installed');

function getStorage(): AsyncLocalStorage<ServerContext> {
  const g = globalThis as Record<symbol, unknown>;
  let storage = g[SERVER_CONTEXT_KEY] as AsyncLocalStorage<ServerContext> | undefined;
  if (!storage) {
    storage = new AsyncLocalStorage<ServerContext>();
    g[SERVER_CONTEXT_KEY] = storage;
  }
  return storage;
}

/**
 * Run a callback with request-scoped `initData` and `globalProps`, safe for
 * concurrent server-side renders.
 *
 * @param context - Partial `initData` and/or `globalProps` for the current render.
 * @param fn - Callback to run inside the server context.
 * @returns The return value of `fn`.
 * @public
 */
export function runWithServerContext<T>(
  context: Partial<ServerContext>,
  fn: () => T,
): T {
  const normalized: ServerContext = {
    initData: context.initData ?? {},
    globalProps: context.globalProps ?? {},
  };
  return getStorage().run(normalized, fn);
}

/**
 * Read the current request-scoped server context, if inside `runWithServerContext`.
 *
 * @internal
 */
export function getServerContext(): ServerContext | undefined {
  return getStorage().getStore();
}

/**
 * Install minimal global `lynx` and thread flags for server-side execution
 * without overwriting an existing host `lynx` runtime.
 *
 * @internal
 */
export function ensureServerGlobals(): void {
  const g = globalThis as Record<string | symbol, unknown>;
  if (g[SERVER_GLOBALS_KEY]) {
    return;
  }
  g[SERVER_GLOBALS_KEY] = true;

  g['__MAIN_THREAD__'] ??= false;
  g['__BACKGROUND__'] ??= false;
  g['__JS__'] ??= false;
  g['__LEPUS__'] ??= false;
  g['__DEV__'] ??= process.env['NODE_ENV'] !== 'production';

  g['lynx'] ??= {
    get __initData(): Record<string, unknown> {
      return getServerContext()?.initData ?? {};
    },
    get __globalProps(): Record<string, unknown> {
      return getServerContext()?.globalProps ?? {};
    },
    getJSModule() {
      return {
        addListener() {},
        removeListener() {},
        trigger() {},
      };
    },
    reportError(error: unknown) {
      console.error('[ReactLynx Server]', error);
    },
  };
}
