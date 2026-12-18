import { defineConfig } from '@rsbuild/core';

import { pluginLynxConfig } from '@lynx-js/config-rsbuild-plugin';
import { pluginReactLynx } from '@lynx-js/react-rsbuild-plugin';

export default defineConfig({
  source: {
    entry: {
      pages: './src/pages.tsx',
      'feed-page': './src/feed-page.tsx',
      'feed-view': './src/feed-view.tsx',
    },
  },
  plugins: [
    pluginReactLynx(),
    pluginLynxConfig({ enableCSSRule: true }),
  ],
  environments: { lynx: {} },
});
