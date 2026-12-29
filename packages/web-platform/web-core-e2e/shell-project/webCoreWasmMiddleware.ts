// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What the dev server gives the pages of the Playwright project `web-core-wasm`,
// which run `@lynx-js/web-core-wasm` in place of `@lynx-js/web-core`.
//
// Both runtimes are served on one origin, because the tests build their own URLs
// (`/?casename=…`, `http://localhost:${PORT}/…`, frames on `other.localhost`).
// Only the shell document (`/` and `/index.html`) differs, by the request header
// `x-lynx-e2e-runtime`, which `fixtures.ts` adds. It is the document rsbuild
// makes, with the runtime's tags in place of web-core's two. A request without
// the header falls through, and nothing here is built before one with it.
//
// web-core's page loads its package's published bundle. The `dist/` of
// web-core-wasm is one file per module, so its client entry is bundled here,
// minified and split at its own `import()`s; the suite's fixed waits then
// measure the runtimes and not the number of files. The bundle's files are
// served under `/wcw/client/`, one directory deep as the modules are, so their
// `new URL('../…', import.meta.url)` names the package's own files. Those are
// served under `/wcw/` by the server's public directory, which is this package.
//
// The page's font is that of web-core's page, whose file is WOFF2. The engine
// reads no compressed font, so the file is unpacked to TrueType. The engine gets
// it with `addEngineFont` and the page with an `@font-face` rule of the same
// descriptors as the one in `resources/font.css`: a bold text is then drawn in
// the regular face on both pages, as that rule declares the file for every weight.
//
// Nothing is written: the builds are kept in memory.

import { readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The request header that names the runtime a shell document loads. */
export const RUNTIME_HEADER = 'x-lynx-e2e-runtime';

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(here, '../../web-core-wasm/dist');
const PACKAGE_PATH = '/node_modules/@lynx-js/web-core-wasm/dist/';
const FONT_FAMILY = 'Noto Sans SC';
const FONT_PATH = '/wcw/NotoSansSC-Regular.ttf';

const HEAD_TAGS =
  `<script type="module">import { addEngineFont } from '/wcw/runtime/fonts.js'; await addEngineFont('${FONT_FAMILY}', '${FONT_PATH}')</script>`
  + '<script type="module" src="/wcw/client/index.js"></script>';
const FONT_STYLE =
  `<style>@font-face { font-family: "${FONT_FAMILY}"; font-style: normal; font-weight: 100 900; font-display: block; src: url("${FONT_PATH}") format("truetype") }</style>`;

interface Served {
  type: string;
  body: Uint8Array;
}

/** What is served from memory, by path. */
async function buildServed(): Promise<Map<string, Served>> {
  const [{ build }, { default: decompress }] = await Promise.all([
    import('esbuild'),
    import('woff2-encoder/decompress'),
  ]);
  const [client, font] = await Promise.all([
    build({
      entryPoints: ['client/index.js', 'runtime/fonts.js'].map((entry) =>
        path.join(dist, entry)
      ),
      bundle: true,
      splitting: true,
      format: 'esm',
      minify: true,
      target: 'chrome135',
      outbase: dist,
      outdir: '/wcw',
      chunkNames: 'client/[name]-[hash]',
      write: false,
      logLevel: 'warning',
    }),
    readFile(path.join(here, '../resources/NotoSansSC-Regular.woff2'))
      .then(decompress),
  ]);
  const served = new Map<string, Served>([
    [FONT_PATH, { type: 'font/ttf', body: font }],
  ]);
  for (const file of client.outputFiles) {
    served.set(file.path, {
      type: 'text/javascript; charset=utf-8',
      body: file.contents,
    });
  }
  return served;
}

let served: Promise<Map<string, Served>> | undefined;

/** rsbuild's shell document with the runtime's tags in place of web-core's. */
async function shellDocument(): Promise<string> {
  const document = await readFile(
    path.join(here, '../www/index.html'),
    'utf8',
  );
  const parts = document.split(
    /<(?:script|link)[^>]*"\/node_modules\/@lynx-js\/web-core\/[^>]*>(?:<\/script>)?/,
  );
  if (parts.length !== 3) {
    throw new Error('www/index.html does not have the two tags of web-core');
  }
  return parts.join('')
    .replace('<head>', `<head>${HEAD_TAGS}`)
    .replace('</head>', `${FONT_STYLE}</head>`);
}

export async function webCoreWasmMiddleware(
  req: IncomingMessage,
  res: ServerResponse,
  next: (error?: unknown) => void,
): Promise<void> {
  const { pathname } = new URL(req.url ?? '/', 'http://localhost');
  try {
    if (pathname.startsWith('/wcw/')) {
      const file = (await (served ??= buildServed())).get(pathname);
      if (file) {
        res.setHeader('Content-Type', file.type);
        res.end(file.body);
        return;
      }
      req.url = req.url!.replace('/wcw/', PACKAGE_PATH);
    } else if (
      req.headers[RUNTIME_HEADER] === 'web-core-wasm'
      && (pathname === '/' || pathname === '/index.html')
    ) {
      await (served ??= buildServed());
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(await shellDocument());
      return;
    }
  } catch (error) {
    next(error);
    return;
  }
  next();
}
