// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The engine realm's host modules checked against the contract the built-ins
// are written against: every member of `web-core-wasm-internal:host` that
// `ts/builtins/native.d.ts` declares. A missing member or a different signature fails `pnpm test:type`.

import type * as Host from 'web-core-wasm-internal:host';

import * as host from './host.ts';

export const hostContract: typeof Host = host;
