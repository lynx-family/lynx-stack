// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The page's errors, as errors of this realm.
//
// The engine is an instance of the page's realm
// (`ts/runtime/engine-instance.ts`), so what a call into it throws is made from
// the page's `Error`. The built-ins of `ts/builtins`, this package's host
// modules and a card's code ask `error instanceof Error` for what they caught,
// with this realm's `Error`: they read the message by it, and it decides an
// answer (`__InvokeUIMethod`'s refusals). So this realm's constructor takes the
// page's errors for its own, here and not at each call. The class a subclass
// names is its own: the change answers for the constructor itself alone.
//
// `Error` is enough. The binding makes no other error (`JsError`), and the
// `RuntimeError` of a trap derives from the page's `Error`.
//
// The program imports this module before the glue's first caller.

const ordinary = Function.prototype[Symbol.hasInstance];
const { Error: PageError } = globalThis.parent as unknown as {
  Error: ErrorConstructor;
};

Object.defineProperty(Error, Symbol.hasInstance, {
  value(this: unknown, value: unknown): boolean {
    return ordinary.call(this as () => void, value)
      || (this === Error && value instanceof PageError);
  },
  configurable: true,
  writable: true,
});

export {};
