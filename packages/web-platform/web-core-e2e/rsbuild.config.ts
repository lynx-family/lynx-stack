import { defineConfig, type HtmlTag } from '@rsbuild/core';
import { fileURLToPath } from 'node:url';
import { ssrMiddleware } from './shell-project/devMiddleware.js';
import { webCoreWasmMiddleware } from './shell-project/webCoreWasmMiddleware.js';
import { createWebVirtualFilesMiddleware } from '@lynx-js/web-rsbuild-server-middleware';

const __filename = fileURLToPath(import.meta.url);
const port = process.env.PORT ?? 3080;
const main = createWebVirtualFilesMiddleware('/middleware');

const webCore = '/node_modules/@lynx-js/web-core/dist/client_prod/static';
const webCoreWasm =
  '/node_modules/@lynx-js/web-core-wasm/dist/client_prod/static';

/** What loads the runtime of each shell document. */
const runtimeTags: Record<string, HtmlTag[]> = {
  index: [
    {
      tag: 'script',
      attrs: { type: 'module', src: `${webCore}/js/client.js` },
    },
    {
      tag: 'link',
      attrs: { rel: 'stylesheet', href: `${webCore}/css/client.css` },
    },
  ],
  // The page's font is the file of web-core's page, with the descriptors of the
  // rule in `resources/font.css`: a bold text is then drawn in the regular face on
  // both pages, as that rule declares the file for every weight.
  'web-core-wasm': [
    {
      tag: 'script',
      attrs: { type: 'module' },
      children: `import { addEngineFont } from '${webCoreWasm}/js/client.js';
await addEngineFont('Noto Sans SC', '/resources/NotoSansSC-Regular.woff2', { style: 'normal', weight: '100 900', display: 'block' });`,
    },
  ],
};

export default defineConfig({
  source: {
    entry: {
      index: './shell-project/index.ts',
      // The document `webCoreWasmMiddleware` answers with.
      'web-core-wasm': './shell-project/index.ts',
    },
  },
  output: {
    assetPrefix: 'auto',
    polyfill: 'off',
    distPath: {
      root: 'www',
    },
  },
  dev: {
    hmr: false,
    liveReload: false,
    writeToDisk: true,
  },
  server: {
    port: Number(port),
    setup: ({ server, action }) => {
      if (action !== 'dev') {
        return;
      }
      server.middlewares.use(webCoreWasmMiddleware);
      server.middlewares.use(ssrMiddleware);
      server.middlewares.use(main);
    },
    publicDir: [
      {
        name: '.',
        copyOnBuild: false,
        watch: false,
      },
      {
        name: '../web-elements/tests/fixtures',
        copyOnBuild: false,
        watch: false,
      },
    ],
    htmlFallback: false,
  },
  html: {
    tags: (tags, { entryName }) => [
      ...runtimeTags[entryName]!,
      ...tags,
    ],
  },
});
