// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The static server of the suite, in place of `rsbuild dev` of `web-core-e2e`,
// which also serves the SSR and middleware routes this package does not run.
//
// One server serves both runtimes on one origin, because the tests build their
// own URLs (`/?casename=…`, `http://localhost:${PORT}/…`, frames on
// `other.localhost`). Only the shell document (`/` and `/index.html`) differs: it
// loads the runtime the request header `x-lynx-e2e-runtime` names, which
// `playwright-fixtures.ts` adds to every shell document a test opens, and
// `web-core-wasm` without it. Paths are those of `web-core-e2e`'s dev server,
// and the cards and resources are that package's own.
//
// The shell document is the one rsbuild makes there, with the runtime's tags in
// place of web-core's two, the tag of the runtime's element in
// `globalThis.lynxViewTag`, and the page font set to Roboto after the shell's
// sheet, whose `body` rule names "Noto Sans SC". It is declared as the regular
// face it is, so bold text is what Chrome synthesizes on both pages. The shell
// script is bundled once at start, as a classic script.
//
// web-core's page loads its package's published bundle. The `dist/` of
// web-core-wasm is one file per module, so its client entry is bundled here,
// minified and split at its own `import()`s; the suite's fixed waits then
// measure the runtimes and not the number of files. The bundle's files are
// served under `/wcw/client/`, one directory deep as the modules are, so their
// `new URL('../…', import.meta.url)` names the package's own files.
//
// web-core's page draws Han and kana in PingFang SC, Chrome's fallback on macOS.
// The other page's engine sees no system font, so for a card that holds such text
// the page registers that font too, read from the system's own file. It is there
// before the first layout: an answer to `fallbackFonts` comes after it and moves
// the page, sometimes under a test's click. Without the file no page registers
// one.
//
// Nothing is written: the builds are kept in memory.

import { existsSync, globSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';

import { build } from 'esbuild';

import { collectionFace } from './collection-face.ts';
import { RUNTIME_HEADER, RUNTIME_TAGS, type Runtime } from './runtimes.ts';

const here = import.meta.dirname;
const webPlatform = path.dirname(here);
const upstream = path.join(webPlatform, 'web-core-e2e');
const webCore = path.join(webPlatform, 'web-core');
const webCoreWasm = path.join(webPlatform, 'web-core-wasm/dist');
const cards = path.join(upstream, 'dist');
for (const needed of [cards, path.join(webCore, 'dist'), webCoreWasm]) {
  if (!existsSync(needed)) {
    throw new Error(
      `${needed} is missing: run \`pnpm turbo build --filter '@lynx-js/web-core-wasm-e2e^...'\` first`,
    );
  }
}

const ROBOTO_PATH = '/fonts/Roboto-Regular.ttf';
const HAN_FAMILY = 'PingFang SC';
const HAN_PATH = '/fonts/han';

// macOS keeps PingFang among its downloaded assets, under a name of its own on
// each machine.
const pingFang = [
  ...globSync(
    '/System/Library/AssetsV2/com_apple_MobileAsset_Font*/*.asset/AssetData/PingFang.ttc',
  ),
  ...globSync('/System/Library/Fonts/PingFang.ttc'),
][0];
const hanFace = pingFang === undefined
  ? undefined
  : collectionFace(readFileSync(pingFang), 'PingFangSC-Regular');

const port = Number(process.env['PORT'] ?? 3080);

const shell = await build({
  entryPoints: [path.join(here, 'shell-project/index.ts')],
  bundle: true,
  format: 'iife',
  target: 'es2022',
  outdir: '/static',
  external: ['/wcw/*', '/node_modules/*'],
  write: false,
  logLevel: 'warning',
});
const shellFile = (extension: string): Uint8Array => {
  const file = shell.outputFiles.find((output) =>
    output.path.endsWith(extension)
  );
  if (file === undefined) {
    throw new Error(`the shell build wrote no ${extension}`);
  }
  return file.contents;
};

const client = await build({
  entryPoints: ['client/index.js', 'runtime/fonts.js'].map((entry) =>
    path.join(webCoreWasm, entry)
  ),
  bundle: true,
  splitting: true,
  format: 'esm',
  minify: true,
  target: 'chrome135',
  outbase: webCoreWasm,
  outdir: '/wcw',
  chunkNames: 'client/[name]-[hash]',
  write: false,
  logLevel: 'warning',
});

const WEB_CORE = '/node_modules/@lynx-js/web-core/';

/** What is served from memory, by path. */
const built = new Map<string, { type: string; body: Uint8Array }>([
  ['/static/js/index.js', { type: '.js', body: shellFile('.js') }],
  ['/static/css/index.css', { type: '.css', body: shellFile('.css') }],
]);
for (const file of client.outputFiles) {
  built.set(file.path, { type: '.js', body: file.contents });
}
if (hanFace !== undefined) built.set(HAN_PATH, { type: '.ttf', body: hanFace });

const WEB_CORE_CLIENT =
  '/node_modules/@lynx-js/web-core/dist/client_prod/static';

/** What loads each runtime, given whether the page's cards hold Han or kana. */
const runtimeTags: Record<Runtime, (han: boolean) => string> = {
  'web-core-wasm': (han) => {
    const fonts = [['Roboto', ROBOTO_PATH]];
    if (han) fonts.push([HAN_FAMILY, HAN_PATH]);
    return `<script type="module">import { addEngineFont } from '/wcw/runtime/fonts.js'; await Promise.all(${
      JSON.stringify(fonts)
    }.map(([family, url]) => addEngineFont(family, url)))</script>`
      + '<script type="module" src="/wcw/client/index.js"></script>';
  },
  'web-core': () =>
    `<script type="module" src="${WEB_CORE_CLIENT}/js/client.js"></script>`
    + `<link rel="stylesheet" href="${WEB_CORE_CLIENT}/css/client.css">`,
};

// After the shell's sheet, whose `body { font-family: "Noto Sans SC" }` would
// otherwise win over an `html` rule.
const styles = (tag: string) =>
  `<style>${tag} { width: 100vw; max-width: 500px }</style>`
  + `<style>@font-face { font-family: Roboto; src: url(${ROBOTO_PATH}); font-weight: 400; font-stretch: 50% 200%; font-style: normal } html, body { font-family: Roboto }</style>`;

const shellDocument = (runtime: Runtime, query: URLSearchParams) => {
  const tag = RUNTIME_TAGS[runtime];
  return `<!DOCTYPE html><html><head><script>globalThis.lynxViewTag = '${tag}'</script>${
    runtimeTags[runtime](showsHan(query))
  }<title>Rsbuild App</title><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><script defer src="/static/js/index.js"></script><link href="/static/css/index.css" rel="stylesheet">${
    styles(tag)
  }</head><body><div id="root"></div></body></html>`;
};

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.ttf': 'font/ttf',
  '.png': 'image/png',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg',
  '.txt': 'text/plain; charset=utf-8',
};
const typeOf = (extension: string) =>
  TYPES[extension.toLowerCase()] ?? 'application/octet-stream';

/** The directory each path prefix is served from. */
const ROOTS: readonly (readonly [prefix: string, directory: string])[] = [
  ['/dist/', cards],
  ['/resources/', path.join(upstream, 'resources')],
  [WEB_CORE, webCore],
  ['/wcw/', webCoreWasm],
];
const roboto = path.join(
  webPlatform,
  'web-core-engine/tests/fixtures/Roboto-Regular.ttf',
);

/** The file a path names, if there is one below the path's root. */
function resolve(pathname: string): string | undefined {
  if (pathname === ROBOTO_PATH) return roboto;
  const root = ROOTS.find(([prefix]) => pathname.startsWith(prefix));
  if (root === undefined) return undefined;
  const [prefix, directory] = root;
  const file = path.join(
    directory,
    path.normalize(`/${pathname.slice(prefix.length)}`),
  );
  return file.startsWith(directory + path.sep)
      && statSync(file, { throwIfNoEntry: false })?.isFile() === true
    ? file
    : undefined;
}

/** Whether a card the shell page shows holds Han characters or kana, and there is a font for them. */
function showsHan(query: URLSearchParams): boolean {
  return hanFace !== undefined
    && [query.get('casename'), query.get('casename2')].some((name) => {
      const file = resolve(`/dist/${String(name)}.web.bundle`);
      return file !== undefined
        && /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(
          readFileSync(file, 'utf8'),
        );
    });
}

const server = createServer((request, response) => {
  const refuse = (status: number, message?: string) => {
    response.statusCode = status;
    response.end(message);
  };
  let url: URL;
  let pathname: string;
  try {
    url = new URL(request.url ?? '/', 'http://localhost');
    pathname = decodeURIComponent(url.pathname);
  } catch {
    refuse(400);
    return;
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    refuse(405);
    return;
  }
  const send = (extension: string, body: string | Uint8Array) => {
    response.setHeader('Content-Type', typeOf(extension));
    response.end(request.method === 'HEAD' ? undefined : body);
  };
  if (pathname === '/' || pathname === '/index.html') {
    const asked = String(request.headers[RUNTIME_HEADER] ?? 'web-core-wasm');
    if (Object.hasOwn(RUNTIME_TAGS, asked)) {
      send('.html', shellDocument(asked as Runtime, url.searchParams));
    } else {
      refuse(400, `unknown ${RUNTIME_HEADER}: ${asked}`);
    }
    return;
  }
  const inMemory = built.get(pathname);
  if (inMemory !== undefined) {
    send(inMemory.type, inMemory.body);
    return;
  }
  const file = resolve(pathname);
  if (file === undefined) refuse(404);
  else send(path.extname(file), readFileSync(file));
});
server.listen(port, () => {
  console.log(
    `[web-core-wasm-e2e] http://localhost:${String(port)}/ (cards: ${cards})`,
  );
});
