// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Which shell document the dev server answers with. rsbuild prepares one for each
// runtime (`rsbuild.config.ts`): `index.html` loads `@lynx-js/web-core`, and
// `web-core-wasm.html` loads `@lynx-js/web-core-wasm`.
//
// Both runtimes are served on one origin and under one address, because the tests
// build their own URLs (`/?casename=…`, `http://localhost:${PORT}/…`, frames on
// `other.localhost`). So the request header `x-lynx-e2e-runtime`, which
// `fixtures.ts` adds, chooses the document of `/` and `/index.html`.

import type { IncomingMessage, ServerResponse } from 'node:http';

/** The request header that names the runtime a shell document loads. */
export const RUNTIME_HEADER = 'x-lynx-e2e-runtime';

export function webCoreWasmMiddleware(
  req: IncomingMessage,
  _res: ServerResponse,
  next: () => void,
): void {
  if (req.headers[RUNTIME_HEADER] === 'web-core-wasm') {
    req.url = req.url?.replace(
      /^\/(?:index\.html)?(?=\?|$)/,
      '/web-core-wasm.html',
    );
  }
  next();
}
