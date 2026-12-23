// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { Rspack } from '@rsbuild/core';

const registerLoader: Rspack.LoaderDefinitionFunction = function(
  source,
  sourceMap,
  meta,
) {
  // A hoisted binding preserves the script's directives and source positions.
  if (this.query !== '?background' && source.includes('registerIsland')) {
    source +=
      '\nfunction registerIsland(factory) { module.exports.create = factory; }\n';
  }
  this.callback(null, source, sourceMap, meta);
};

export default registerLoader;
