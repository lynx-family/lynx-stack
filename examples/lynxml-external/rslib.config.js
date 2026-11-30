import { defineExternalBundleRslibConfig } from '@lynx-js/lynx-bundle-rslib-config';
import { pluginLynx } from '@lynx-js/rsbuild-plugin';

export default defineExternalBundleRslibConfig({
  id: 'math',
  source: {
    entry: {
      math: './xml/math.lynxml',
      format: './xml/format.lynxml',
    },
  },
  plugins: [pluginLynx()],
}, { engineVersion: '3.9' });
