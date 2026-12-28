// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { requestScriptFrame } from 'web-core-wasm-internal:host';
import { reportException } from 'web-core-wasm:event-target';

// One realm's animation-frame callbacks, preloaded as the
// `web-core-wasm:animation-frame` ESM.
//
// `web-core-wasm:runtime` gives an MTS entry `lynx.requestAnimationFrame` from
// here. None of them is installed as a global.
//
// # What lives here and what lives in the host
//
// The callbacks and the demand. The callbacks are realm values, so they stay
// here under the ids this module hands out. The demand is the one fact the host
// needs: `requestScriptFrame(true)` when the first callback is filed and
// `requestScriptFrame(false)` when the last one is cancelled, never once per
// callback. The host answers a pending demand by calling
// `__WebCoreWasmBeginFrame` on this module, in this realm, with the frame's
// timestamp.
//
// A callback that throws is reported through `web-core-wasm:event-target`'s
// `reportException`, and the frame's other callbacks still run.

const callbacks = new Map<number, (milliseconds: number) => void>();
let nextId = 1;
/** Whether the host was last told this realm wants a frame. */
let frameRequested = false;

/** Tells the host about a change in whether any callback is waiting. */
function updateFrameRequest() {
  const pending = callbacks.size > 0;
  if (pending === frameRequested) return;
  frameRequested = pending;
  requestScriptFrame(pending);
}

export function requestAnimationFrame(
  callback: (milliseconds: number) => void,
): number {
  if (typeof callback !== 'function') {
    throw new TypeError('requestAnimationFrame requires a function');
  }
  const id = nextId++;
  callbacks.set(id, callback);
  updateFrameRequest();
  return id;
}

export function cancelAnimationFrame(id: number): undefined {
  callbacks.delete(id);
  updateFrameRequest();
  return undefined;
}

/**
 * Drops every waiting callback and withdraws the demand: what a realm's
 * teardown does, since no frame it asked for should run after it.
 */
export function clearAnimationFrames(): undefined {
  callbacks.clear();
  updateFrameRequest();
  return undefined;
}

/**
 * Runs the callbacks that were waiting when this frame began, each with the
 * frame's timestamp in milliseconds. The host calls this while handling the
 * browser's animation frame for this realm.
 *
 * Each callback is removed before it runs, and one a callback files waits for
 * the next frame: the ids are read once, up front. The host's demand bit was
 * consumed by the frame that led here, so it is cleared first and raised again
 * by whatever is still waiting at the end.
 */
export function __WebCoreWasmBeginFrame(milliseconds: number): undefined {
  frameRequested = false;
  for (const id of Array.from(callbacks.keys())) {
    const callback = callbacks.get(id);
    callbacks.delete(id);
    if (callback) {
      try {
        callback(milliseconds);
      } catch (error) {
        reportException(error);
      }
    }
  }
  updateFrameRequest();
  return undefined;
}
