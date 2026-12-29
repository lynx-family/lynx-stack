// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The base of every time in a message between the page and the engine's Worker:
// `performance.timeOrigin + performance.now()` of the thread that sends it.
//
// Each thread's `performance.now()` counts from an origin of its own, so a time
// that crosses is written on the common base, and the thread that receives it
// subtracts its own origin. No difference between the two origins is kept.

/** `time`, of this thread's `performance.now()`, as a message has it. */
export function toMessageTime(time: number): number {
  return performance.timeOrigin + time;
}

/** The time a message has, as this thread's `performance.now()` counts. */
export function fromMessageTime(time: number): number {
  return time - performance.timeOrigin;
}
