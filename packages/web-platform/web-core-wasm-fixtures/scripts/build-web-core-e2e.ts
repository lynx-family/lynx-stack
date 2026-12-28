// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
// Compiles the end-to-end cards of web-core that `card-check.ts` of
// `web-core-wasm` opens, to `dist/web-core-e2e/`: the pages, the lazy bundles
// they load in `containers/`, and the split-chunk card in a directory of its
// own, because it asks for its chunks as separate files. The compiler options
// are those of the config files beside the sources. The check answers the
// `file:` URLs the asset prefix makes by their last segment.
//
// Each group is a build of its own, because all of them are of the environment
// `web`, whose name the bundles' file names carry.
import path from 'node:path';

import { pluginReactLynx } from '@lynx-js/react-rsbuild-plugin';
import type { PluginReactLynxOptions } from '@lynx-js/react-rsbuild-plugin';
import { createRsbuild } from '@rsbuild/core';
import type { RsbuildConfig } from '@rsbuild/core';

import { engineVersion, webCoreE2eEntries } from './web-core-e2e-cards.ts';

interface Group {
  names: string[];
  /** The directory below `dist/web-core-e2e`, with a slash before it. */
  directory: string;
  options?: PluginReactLynxOptions;
  splitChunks?: RsbuildConfig['splitChunks'];
}

const splitChunkCard = 'config-splitchunk-split-by-experience';

const groups: Group[] = [
  {
    directory: '',
    names: [
      'api-animate',
      'api-animation-event',
      'api-devtool-event',
      'api-exposure-custom-event-handler',
      'api-exposure-no-fake-disappear',
      'api-exposure-stop-events-has-dataset',
      'api-frame-auto-height',
      'api-frame-data-update',
      'api-frame-inner',
      'api-global-disallowed-vars',
      'api-inject-style-rules',
      'api-invoke-fail',
      'api-invoke-success',
      'api-nativemodules-bridge-call',
      'api-nativemodules-call',
      'api-sendGlobalEvent',
      'api-setSharedData',
      'api-updateData',
      'basic-bindtap',
      'basic-bindtap-detail',
      'basic-element-image-auto-size',
      'basic-element-image-src',
      'basic-element-list-waterfall',
      'basic-element-scroll-view-event-scroll',
      'basic-element-scroll-view-event-scrolltolower',
      'basic-element-scroll-view-event-scrolltoupper',
      'basic-element-scroll-view-scroll-to-index',
      'basic-element-text-bindlayout',
      'basic-element-text-color',
      'basic-element-text-extra-font-family',
      'basic-element-x-foldview-ng-method-setFoldExpanded-overflow',
      'basic-element-x-input-bindinput',
      'basic-element-x-input-placeholder-pseudo-element',
      'basic-element-x-overlay-ng-demo',
      'basic-element-x-refresh-view-demo',
      'basic-element-x-swiper-current',
      'basic-element-x-swiper-mode-carousel',
      'basic-element-x-swiper-mode-flat-coverflow',
      'basic-element-x-textarea-getValue',
      'basic-element-x-viewpager-ng-bindchange',
      'basic-lazy-component',
      'basic-ref-main-invoke-ui-method',
      'basic-vw-vh-unit',
    ],
  },
  {
    directory: '/containers',
    names: ['config-lazy-component-bindtap', 'config-lazy-component-css'],
    options: { experimental_isLazyBundle: true },
  },
  {
    directory: `/${splitChunkCard}`,
    names: [splitChunkCard],
    options: { firstScreenSyncTiming: 'jsReady' },
    splitChunks: { preset: 'default', filename: '[name].[contenthash:8].js' },
  },
];

const cwd = path.resolve(import.meta.dirname, '..');

for (const { names, directory, options, splitChunks = false } of groups) {
  const rsbuild = await createRsbuild({
    cwd,
    config: {
      mode: 'production',
      plugins: [pluginReactLynx({ engineVersion, ...options })],
      source: { entry: {} },
      splitChunks,
      output: {
        distPath: { root: `dist/web-core-e2e${directory}` },
        cleanDistPath: false,
        assetPrefix: `file:///web-core-e2e${directory}`,
      },
      environments: { web: { source: { entry: webCoreE2eEntries(names) } } },
    },
  });
  await (await rsbuild.build()).close();
}
