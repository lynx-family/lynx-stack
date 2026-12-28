// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The engine's WebAssembly module, compiled once per page. The page's instance
// is made of it (`engine-instance.ts`), and so is the one of the Worker that
// compiles its functions ahead of the first view (`warm-up.ts`).
//
// The compile starts as the client entry evaluates, as web-core's does
// (`wasm.ts`), so it does not wait for a view, the instance module or
// the engine's program. The instances share one compiled module: a browser that
// compiles a function at its first call, as Chrome does, compiles it for
// every later instance too.
//
// A `WebAssembly.Module` is no shared memory: each
// instance has a memory of its own.
//
// A failure ends the views that wait for it. The next view asks again, so one
// lost request does not end every later view of the page.

let compiled: Promise<WebAssembly.Module> | undefined;

/** The compiled module; the first call starts the request and the compile. */
export function engineModule(): Promise<WebAssembly.Module> {
  if (compiled === undefined) {
    const url = new URL('../engine/web_core_wasm_bg.wasm', import.meta.url);
    compiled = WebAssembly.compileStreaming(fetch(url));
    // Also marks the failure as handled on a page that has no view.
    compiled.catch(() => {
      compiled = undefined;
    });
  }
  return compiled;
}
