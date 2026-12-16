// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { RuntimeModule } from '@rspack/core';

import { RuntimeGlobals as LynxRuntimeGlobals } from '@lynx-js/webpack-runtime-globals';

type LynxCacheEventsRuntimeModule = new() => RuntimeModule;

export function createLynxCacheEventsRuntimeModule(
  webpack: typeof import('@rspack/core').rspack,
): LynxCacheEventsRuntimeModule {
  return class LynxCacheEventsRuntimeModule extends webpack.RuntimeModule {
    constructor() {
      super(
        'webpack/runtime/lynx cache events',
        webpack.RuntimeModule.STAGE_TRIGGER,
      );
    }

    override generate(): string {
      const { RuntimeGlobals } = this.compilation!.compiler.webpack;

      return `// lynx cache events
const cleanupList = []
for (const { setup } of ${LynxRuntimeGlobals.lynxCacheEventsSetupList}) {
  cleanupList.push(setup());
}

const onLoaded = () => {
    ${LynxRuntimeGlobals.lynxCacheEvents}.loaded = true;
    try {
      for (const cleanup of cleanupList) {
        cleanup()
      }
    } finally {
      cleanupList.length = 0;
      ${LynxRuntimeGlobals.lynxCacheEvents}.cachedActions = [];
      ${LynxRuntimeGlobals.lynxCacheEventsSetupList} = [];
    }
  }
var next = ${RuntimeGlobals.startup};
${RuntimeGlobals.startup} = () => {
  const result = next();
  if (typeof result?.then === 'function') {
    return Promise.resolve(result).finally(onLoaded);
  }
  onLoaded();
  return result;
}

${LynxRuntimeGlobals.lynxCacheEvents}.loaded = false;
${LynxRuntimeGlobals.lynxCacheEvents}.cachedActions = [];
`;
    }
  };
}
