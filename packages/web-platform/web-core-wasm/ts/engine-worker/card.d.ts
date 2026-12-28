// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The module `scripts/build-programs.ts` makes of the program of one card,
// `ts/engine-realm/index.ts`.

declare module 'web-core-wasm:card' {
  export const createCard: import('../engine-realm/card-host.ts').CreateCard;
}
