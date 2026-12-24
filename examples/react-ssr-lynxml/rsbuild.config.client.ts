import { defineConfig } from '@rsbuild/core';

import { pluginReactLynx } from '@lynx-js/react-rsbuild-plugin';

export default defineConfig({
  source: {
    entry: {
      main: './src/client/index.tsx',
    },
  },
  plugins: [
    pluginReactLynx({
      enableCSSSelector: true,
    }),
  ],
  environments: {
    web: {},
  },
});
