// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// A thrown value as text, for a message or an error made of it. What a script
// throws is any value: one the other thread can be given is posted as it is, and
// another as an error with the same text.

export function describe(
  error: unknown,
): { message: string; stack: string | undefined } {
  if (error instanceof Error) {
    return { message: `${error.name}: ${error.message}`, stack: error.stack };
  }
  return { message: String(error), stack: undefined };
}

/** What is posted for a thrown value that cannot be cloned. */
export function describedError(thrown: unknown): Error {
  const { message, stack } = describe(thrown);
  const error = new Error(message);
  if (stack !== undefined) error.stack = stack;
  return error;
}

/** The message of a thrown value alone. */
export function messageOf(error: unknown): string {
  const { message } = (error ?? {}) as { message?: unknown };
  return typeof message === 'string' ? message : String(error);
}
