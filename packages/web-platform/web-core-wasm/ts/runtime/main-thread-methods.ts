// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The UI methods the main thread answers for an element it runs itself, by the
// kind's name in the engine (`Kind::name`, `src/ops/mod.rs`).
//
// The engine's program reads the table to tell whether a call is one of these,
// before the methods every element has, which the engine answers. The modules
// that hold the methods are typed by it, so the two cannot disagree.

export const MAIN_THREAD_METHODS = {
  'web-view': ['reload'],
  'audio': [
    'play',
    'stop',
    'pause',
    'resume',
    'seek',
    'mute',
    'setVolume',
    'prepare',
    'playerInfo',
  ],
} as const;

/** A UI method; its result is the call's `data`, and a throw is web-core's `PARAM_INVALID`. */
export type ElementMethod = (params: Record<string, unknown>) => unknown;

/** The methods of one of the kinds, all of them. */
export type MethodsOf<K extends keyof typeof MAIN_THREAD_METHODS> = Readonly<
  Record<(typeof MAIN_THREAD_METHODS)[K][number], ElementMethod>
>;

/** Whether `method` of an element of `kind` is the main thread's. */
export function isMainThreadMethod(kind: string, method: string): boolean {
  if (!Object.hasOwn(MAIN_THREAD_METHODS, kind)) return false;
  const methods: readonly string[] =
    MAIN_THREAD_METHODS[kind as keyof typeof MAIN_THREAD_METHODS];
  return methods.includes(method);
}
