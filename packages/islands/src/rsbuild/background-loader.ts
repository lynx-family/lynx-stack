// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { Rspack } from '@rsbuild/core';

const backgroundLoader: Rspack.LoaderDefinitionFunction = function(
  source,
  sourceMap,
  meta,
) {
  // A hoisted binding preserves the script's directives and source positions.
  if (
    /\bemitIslandEvent\b/.test(source)
    && !/\b(?:import|function|var|let|const)\b[^;\n]+\bemitIslandEvent\b/.test(
      source,
    )
  ) {
    source +=
      '\nfunction emitIslandEvent(instanceId, event) { if (typeof lynx !== \'undefined\' && typeof lynx.getJSModule === \'function\') { var emitter = lynx.getJSModule(\'GlobalEventEmitter\'); if (emitter) emitter.emit(\'@lynx-js/islands:event:\' + instanceId, [event]); } }\n';
  }
  this.callback(null, source, sourceMap, meta);
};

export default backgroundLoader;
