import { defineConfig } from '@rsbuild/core';

import { pluginIslands } from '@lynx-js/islands/rsbuild';
import { pluginReactLynx } from '@lynx-js/react-rsbuild-plugin';

const port = Number(process.env['PORT'] ?? 3487);
const mathBundleURL = new URL(
  process.env['LYNXML_MATH_BUNDLE_URL']
    ?? `http://localhost:${port}/math.lynx.bundle`,
);

export default defineConfig(({ command }) => ({
  source: {
    entry: { host: './src/index.jsx' },
    define: {
      __MATH_BUNDLE_URL__: JSON.stringify(mathBundleURL.href),
      __COUNTER_BUNDLE_URL__: JSON.stringify(
        `http://localhost:${port}/counter.lynx.bundle`,
      ),
      __LABEL_BUNDLE_URL__: JSON.stringify(
        `http://localhost:${port}/label.lynx.bundle`,
      ),
      __SLOW_LABEL_BUNDLE_URL__: JSON.stringify(
        command === 'dev'
          ? `http://localhost:${port}/slow/label.lynx.bundle`
          : `http://localhost:${port}/label.lynx.bundle`,
      ),
      __MISSING_BUNDLE_URL__: JSON.stringify(
        `http://localhost:${port}/missing.lynx.bundle`,
      ),
    },
  },
  plugins: [
    pluginReactLynx({ engineVersion: '3.9' }),
    pluginIslands({ inline: { format: './xml/format.lynxml' } }),
  ],
  environments: { lynx: {} },
  server: {
    port,
    strictPort: true,
    setup: ({ server }) => {
      server.middlewares.use((req, _res, next) => {
        if (req.url === '/slow/label.lynx.bundle') {
          req.url = '/label.lynx.bundle';
          setTimeout(next, 2500);
          return;
        }
        next();
      });
    },
    publicDir: [
      { name: 'xml', copyOnBuild: false },
      { name: 'dist-external-bundle/math' },
      { name: 'dist-external-bundle/label' },
      { name: 'dist-external-bundle/counter' },
    ],
  },
}));
