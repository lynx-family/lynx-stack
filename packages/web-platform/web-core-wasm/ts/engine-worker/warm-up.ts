// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Compiles the engine's functions before the page's first view needs them.
//
// Chrome compiles a WebAssembly function at its first call, so a first screen
// waits for the compilation of each function it calls. The instances of a module
// share its compiled functions, on whichever thread they run. So as the
// engine's Worker starts, beside the module's download (`instance.ts`), a Worker
// of its own is started that runs a small built-in card through an engine of its
// own (`ts/warm-up/`) and then ends.
//
// A card does not wait for it and does not use it: one that is there when the
// page loads starts beside it. A Worker that cannot start or fails is not
// reported: the cards compile what they call, as they would without it.

import { engineModule } from './instance.ts';

/** Starts the sample; the engine's Worker calls it once, as it starts. */
export function warmUpEngine(): void {
  if (typeof Worker === 'undefined') return;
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
  engineModule().then(
    (module) => {
      worker.postMessage(module);
    },
    () => {
      worker.terminate();
    },
  );
}
