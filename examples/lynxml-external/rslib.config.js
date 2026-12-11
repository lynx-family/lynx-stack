import {
  pluginIslands,
  withLynxmlEngineVersion,
} from '@lynx-js/islands/rsbuild';
import { defineExternalBundleRslibConfig } from '@lynx-js/lynx-bundle-rslib-config';
import { pluginLynx } from '@lynx-js/rsbuild-plugin';

const defineBundle = withLynxmlEngineVersion(defineExternalBundleRslibConfig);

export default {
  lib: ['math', 'label'].map(name => {
    const { lib: [lib], plugins } = defineBundle({
      id: name,
      source: { entry: { [name]: `./xml/${name}.lynxml` } },
      output: { distPath: { root: `dist-external-bundle/${name}` } },
      plugins: [pluginLynx(), pluginIslands()],
    });
    return {
      ...lib,
      id: `lynx-${name}`,
      plugins: [...lib.plugins, ...plugins],
    };
  }),
};
