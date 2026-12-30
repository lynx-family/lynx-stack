// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import path from 'node:path';

import { pluginReactLynx } from '@lynx-js/react-rsbuild-plugin';
import { defineConfig } from '@rsbuild/core';

import { pluginCssCustomSections } from './scripts/css-custom-sections.ts';

// The cards of `web-core-e2e` that the tests read too, compiled here from their
// sources: its own build has neither this engine version nor `DEBUG=lynx`.
const webCoreE2eCards = path.resolve(
  import.meta.dirname,
  '../web-core-e2e/tests/reactlynx',
);

const entries = {
  'css-custom-sections': path.join(
    import.meta.dirname,
    'src/css-custom-sections/index.jsx',
  ),
  ...Object.fromEntries(
    [
      'basic-bindtap',
      'basic-class-selector',
      'basic-performance-large-css',
      'basic-mts-run-on-main-thread',
      'basic-mts-run-on-background',
    ].map((name) => [name, path.join(webCoreE2eCards, name, 'index.jsx')]),
  ),
};

export default defineConfig({
  plugins: [
    pluginReactLynx({ engineVersion: '4.1.0' }),
    pluginCssCustomSections('web-css-custom-sections'),
  ],
  source: { entry: {} },
  // Each card has a compilation and an output directory of its own, so no chunk
  // is shared between cards.
  environments: Object.fromEntries(
    Object.entries(entries).map(([name, entry]) => [`web-${name}`, {
      source: { entry: { [name]: entry } },
      output: { distPath: { root: `dist/${name}` } },
    }]),
  ),
});
