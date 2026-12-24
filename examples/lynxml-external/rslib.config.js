import { pluginIslands } from '@lynx-js/islands/rsbuild';
import { defineExternalBundleRslibConfig } from '@lynx-js/lynx-bundle-rslib-config';
import { pluginLynx } from '@lynx-js/rsbuild-plugin';

export default {
  lib: ['math', 'label', 'counter', 'greeting'].map(name => {
    const { lib: [lib], plugins } = defineExternalBundleRslibConfig({
      id: name,
      source: { entry: { [name]: `./xml/${name}.lynxml` } },
      output: { distPath: { root: `dist-external-bundle/${name}` } },
      plugins: [pluginLynx(), pluginIslands()],
    }, { engineVersion: '3.9' });
    return {
      ...lib,
      id: `lynx-${name}`,
      plugins: [...lib.plugins, ...plugins],
    };
  }),
};
