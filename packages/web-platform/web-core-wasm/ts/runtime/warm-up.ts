// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Compiles the engine's functions before the page's first view needs them.
//
// Chrome compiles a WebAssembly function at its first call, so a first screen
// waits for the compilation of each function it calls. The instances of a module
// share its compiled functions, on whichever thread they run. So as the client
// entry evaluates, beside the module's download (`engine-module.ts`), a Worker
// is started that runs a small built-in card through an engine of its own
// (`ts/warm-up/`) and then ends.
//
// A view does not wait for it and does not use it. One that is there when the
// page loads starts beside it. A Worker that cannot start or fails is not
// reported: the views compile what they call, as they would without it.
//
// The glue of the page's own instance is asked for here too, beside the module
// (`engine-instance.ts`).
//
// Where there is no `Worker`, nothing is started and nothing is downloaded.

import { loadEngineGlue } from './engine-instance.ts';
import { engineModule } from './engine-module.ts';

/** Asks for the engine's module and glue and starts the sample; the client entry calls it once. */
export function warmUpEngine(): void {
  if (typeof Worker === 'undefined') return;
  const compiled = engineModule();
  void loadEngineGlue();
  let worker: Worker;
  try {
    worker = new Worker(new URL('../warm-up/index.js', import.meta.url), {
      type: 'module',
    });
  } catch {
    return;
  }
  worker.addEventListener('error', (event) => {
    event.preventDefault();
    worker.terminate();
  });
  compiled.then(
    (module) => {
      worker.postMessage(module);
    },
    () => {
      worker.terminate();
    },
  );
}
