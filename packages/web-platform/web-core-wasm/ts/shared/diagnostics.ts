// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// `web-core-wasm:diagnostics` of the main-thread script realm, in place of the module of
// that name in `ts/builtins`, whose `console` joins its arguments into one
// string because its host member takes text. The realm is a frame with a
// console of its own, so the card's `console` is that one, as in web-core, and
// an argument reaches it as the value the card passed.
//
// The rest of the module is the shared one's.

import { printable, reportError } from 'web-core-wasm:diagnostics';

import { natives } from './realm-host.ts';

export { printable, reportError };

/** The realm's console, which the built-ins and every card body read at the call. */
export const console: Console = natives.console;
