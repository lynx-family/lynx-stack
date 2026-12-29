// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import path from 'node:path';

import { pluginReactLynx } from '@lynx-js/react-rsbuild-plugin';
import { defineConfig } from '@rsbuild/core';

import { pluginCssCustomSections } from './scripts/css-custom-sections.ts';
import {
  engineVersion,
  webCoreE2eEntries,
} from './scripts/web-core-e2e-cards.ts';

const entries = {
  ...Object.fromEntries([
    'css-custom-sections',
    'web-core-wasm-animation',
    'web-core-wasm-list',
    'web-core-wasm-media',
    'web-core-wasm-nested-text',
    'web-core-wasm-overlay',
    'web-core-wasm-page',
    'web-core-wasm-paint',
    'web-core-wasm-pointer-state',
    'web-core-wasm-progress',
    'web-core-wasm-scroll',
    'web-core-wasm-skipped',
    'web-core-wasm-weight',
  ].map((name) => [
    name,
    path.join(import.meta.dirname, 'src', name, 'index.jsx'),
  ])),
  ...webCoreE2eEntries([
    'basic-bindtap',
    'basic-class-selector',
    'basic-performance-large-css',
    'basic-mts-run-on-main-thread',
    'basic-mts-run-on-background',
  ]),
};

export default defineConfig({
  plugins: [
    pluginReactLynx({ engineVersion }),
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
