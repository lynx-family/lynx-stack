// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Compiles a function body of the card, or of its boot, in this realm.
//
// A page without a script nonce is served by `Function`. Where the page's
// scripts carry one, its Content-Security-Policy may refuse `Function`, which
// needs `'unsafe-eval'`, and allows a `<script>` that carries the nonce: that
// is how web-core loads a card's main-thread script (`loadScript`,
// `createIFrameRealm.ts` upstream). This realm's document has the page's
// policy, and the nonce is the program's own (`ts/runtime/engine-realm.ts`).
//
// Such a `<script>` runs as it is inserted. Its text is the function
// expression `Function` would have made, with the same two lines before the
// body, and hands it over as a property of its own element. A body with a
// syntax error is reported by an `error` event on the window, during the
// insertion; it is thrown here instead, as `Function` throws it. A browser may
// call the window's listeners in the order they were added, `capture` or not, so
// this one is added as the module evaluates: before that of `index.ts`, which
// imports it through `host.ts` and takes such an event for an engine error.

import type { CompileBody } from '../shared/realm-host.ts';

const nonce = (document.currentScript as HTMLScriptElement | null)?.nonce;

let inserting = false;
let refused: unknown;
if (nonce) {
  addEventListener('error', (event) => {
    if (!inserting) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    refused = event.error;
  });
}

function inScript(head: string, parameters: string, body: string): unknown {
  const script = document.createElement('script') as HTMLScriptElement & {
    compiled?: unknown;
  };
  script.nonce = nonce ?? '';
  script.textContent =
    `document.currentScript.compiled = ${head}(${parameters}\n) {\n${body}\n}`;
  refused = undefined;
  inserting = true;
  document.head.append(script);
  inserting = false;
  script.remove();
  if (refused !== undefined) throw refused;
  if (script.compiled === undefined) {
    throw new Error(
      'the page\'s Content-Security-Policy refused a script of the card',
    );
  }
  return script.compiled;
}

export const compileFunction: CompileBody = nonce
  ? (parameters, body) => inScript('function anonymous', parameters, body)
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  : (parameters, body) => new Function(parameters, body);

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new(
  parameters: string,
  body: string,
) => unknown;

export const compileAsyncFunction: CompileBody = nonce
  ? (parameters, body) => inScript('async function anonymous', parameters, body)
  : (parameters, body) => new AsyncFunction(parameters, body);
