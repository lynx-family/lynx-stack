// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The two runtimes a test runs against with the tag of each one's element, and
// the request header that tells the server (`server.ts`) which one a test's
// shell document loads. The tags are written here a second time, because
// neither package exports its tag to a program without a DOM: they are
// `ts/shared/lynx-view-tag.ts` of `web-core-wasm` and `LynxViewElement.tag` of
// `web-core`.

export const RUNTIME_TAGS = {
  'web-core-wasm': 'lynx-view-exp',
  'web-core': 'lynx-view',
} as const;
export type Runtime = keyof typeof RUNTIME_TAGS;
export const RUNTIME_HEADER = 'x-lynx-e2e-runtime';
