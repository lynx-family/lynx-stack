// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Compiles a function body of the card, or the text of its boot.
//
// The cards of a page share the Worker's global object, so a card's body is
// compiled inside a `with` of the object that stands for the
// card's global object (`ts/engine-worker/scope.ts`). A `with` needs a sloppy function around it, which `Function`
// makes; the card's own function is strict by the directive its body begins
// with (`src/bundle/function_body.rs`), so a name the card assigns must exist,
// on the scope or on the Worker's global.
//
// The body begins on the third line of the text, as in a function `Function`
// makes of it alone, which is where the `error` event says it begins.
//
// The boot text takes everything it reads from `require` and is compiled
// without the scope.

import type { CompileBody } from '../shared/realm-host.ts';

/** Compiles over the `scope` of one card. */
export function createCompileFunction(scope: object): CompileBody {
  return (parameters, body) =>
    // eslint-disable-next-line @typescript-eslint/no-implied-eval, @typescript-eslint/no-unsafe-call
    new Function(
      '__WebCoreWasmScope',
      `with (__WebCoreWasmScope) return function (${parameters}) {${body}\n}`,
    )(scope);
}

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new(
  parameters: string,
  body: string,
) => unknown;

export const compileAsyncFunction: CompileBody = (parameters, body) =>
  new AsyncFunction(parameters, body);
