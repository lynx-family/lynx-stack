import { defineConfig } from '@rsbuild/core';

import { pluginInlineResources } from '@lynx-js/lynx-bundle-rslib-config';
import { pluginReactLynx } from '@lynx-js/react-rsbuild-plugin';
import { pluginLynx } from '@lynx-js/rsbuild-plugin';

export default defineConfig({
  source: { entry: { 'island-inline': './index.jsx' } },
  environments: { lynx: {} },
  plugins: [
    pluginReactLynx({ engineVersion: '3.9' }),
    pluginInlineResources({
      'island-inline': { math: '../lynxml-external/xml/math.lynxml' },
    }, [pluginLynx()]),
  ],
  server: { port: Number(process.env['PORT'] ?? 3488), strictPort: true },
});
