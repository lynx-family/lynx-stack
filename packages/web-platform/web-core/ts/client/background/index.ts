// Copyright 2023 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/**
 * The body of the background thread worker. It starts a card for each
 * `WorkerStartMessage` posted to it.
 *
 * @packageDocumentation
 */

import { closeSharedWorkerMessage } from '../../constants.js';
import type { WorkerStartMessage } from '../../types/index.js';
import { startBackgroundThread } from './background-apis/startBackgroundThread.js';

// @ts-expect-error
globalThis.nativeConsole = console;

function start(message: WorkerStartMessage): void {
  if (!globalThis.SystemInfo) {
    globalThis.SystemInfo = message.systemInfo;
  }
  startBackgroundThread(message);
}

globalThis.onmessage = (ev) => start(ev.data as WorkerStartMessage);

// A shared worker receives these messages on a port for each card instead. Set
// this synchronously, or the first connection gets lost.
Object.assign(globalThis, {
  onconnect: ({ ports: [port] }: MessageEvent) => {
    port!.onmessage = (ev) => {
      if (ev.data === closeSharedWorkerMessage) {
        globalThis.close();
      } else {
        start(ev.data as WorkerStartMessage);
      }
    };
  },
});
Object.assign(globalThis, {
  module: { exports: null },
});
