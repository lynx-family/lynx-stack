// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

// A web card with `encoding: 'CSS'` custom sections, for the Rust tests of
// `web-core-wasm`. No ReactLynx build writes such a card today: a lazy bundle's
// CSS is routed into its `StyleInfo` on the web target (`routeSections` in
// `WebEncodePlugin`). The plugin below adds two such sections through the
// template plugin's public `beforeEncode` hook, so that
// `@lynx-js/web-core/encode` itself writes them into the
// `CustomSectionsStyleInfo` section (label 7) of the emitted bundle.
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { defineConfig, type Rspack } from '@lynx-js/rspeedy';
import { CSS, LynxTemplatePlugin } from '@lynx-js/template-webpack-plugin';

import { commonConfig } from '../commonConfig.js';

const caseName = 'config-css-custom-sections';

/** The CSS file of each named section, by section name. */
const sections = {
  CSS: 'CSS.css',
  'A &/中': 'named.css',
};

const cssCustomSections: Rspack.RspackPluginInstance = {
  apply(compiler: Rspack.Compiler) {
    compiler.hooks.thisCompilation.tap(caseName, (compilation) => {
      const hooks = LynxTemplatePlugin.getLynxTemplatePluginHooks(
        compilation as unknown as Parameters<
          typeof LynxTemplatePlugin.getLynxTemplatePluginHooks
        >[0],
      );
      hooks.beforeEncode.tap(caseName, (options) => {
        for (const [section, file] of Object.entries(sections)) {
          const cssPath = path.join(import.meta.dirname, file);
          compilation.fileDependencies.add(cssPath);
          options.encodeData.customSections[section] = {
            encoding: 'CSS',
            content: {
              ruleList: CSS.parse(readFileSync(cssPath, 'utf8')).root,
            },
          };
        }
        return options;
      });
    });
  },
};

export default defineConfig({
  ...commonConfig(),
  source: {
    entry: {
      [caseName]: path.join(import.meta.dirname, 'index.jsx'),
    },
  },
  tools: {
    rspack: {
      plugins: [cssCustomSections],
    },
  },
});
