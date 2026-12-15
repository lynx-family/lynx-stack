import { defineConfig } from '@rsbuild/core';
import { pluginSourceBuild } from '@rsbuild/plugin-source-build';
import { pluginEslint } from '@rsbuild/plugin-eslint';

export default defineConfig({
  source: {
    entry: {
      client: './ts/client/index.ts',
    },
  },
  output: {
    sourceMap: {
      js: 'source-map',
      // Off: with CSS source maps, css-loader appends each module's map, with
      // its original source, to the CSS that `?inline` imports, such as
      // `in_shadow.css`. That string stays alive on the main thread (0.39 MiB
      // of JS heap) and every <lynx-view> links a copy of it.
      css: false,
    },
    distPath: {
      root: './dist/client_prod',
    },
    filename: {
      js: '[name].js',
      css: '[name].css',
    },
    assetPrefix: 'auto',
    module: true,
  },
  splitChunks: false,
  tools: {
    htmlPlugin: false,
  },
  plugins: [
    pluginSourceBuild({
      sourceField: '@lynx-js/source-field',
    }),
    pluginEslint({
      eslintPluginOptions: {
        configType: 'flat',
      },
    }),
  ],
});
