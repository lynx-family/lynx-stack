// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
// @ts-nocheck
/* istanbul ignore file -- stringified into the application runtime */

export default function() {
  var common = $RuntimeGlobals_lynxCommonChunks$ = lynx.getCustomSectionSync(
    '__lynxCommonChunks',
  );

  var preloads = {};
  // Start all external startup requests before waiting for any of them.
  // The startup module still installs their factories in dependency order.
  if ($MAIN_THREAD$ && common.initial) {
    for (var id of common.initial) {
      preloads[id] = lynx.fetchBundle(
        $RuntimeGlobals_publicPath$ + common.chunks[id][1],
        {},
      );
    }
  }

  function prepareCommonDependencies(ids) {
    for (var id of ids) {
      var dependencies = common.dependencies[id];
      if (!dependencies) continue;
      for (var dep of dependencies) {
        if (installedChunks[dep] !== 1) loadCommonChunk(dep);
      }
    }
  }

  function loadCommonChunk(chunkId, promises) {
    var record = common.chunks[chunkId];
    if (!record) return false;
    var section = record[0];
    var path = record[1];

    function load(response) {
      if (path && (!response || response.code !== 0)) {
        throw new Error(
          'Failed to fetch common chunk ' + path + ': '
            + JSON.stringify(response),
        );
      }
      var result = lynx.loadScript(
        section,
        path ? { bundleName: response.url } : {},
      );
      // The background host initializes its AMD wrapper itself. The main
      // thread evaluates a factory bound to the loading entry.
      var chunk = $MAIN_THREAD$ ? result(globDynamicComponentEntry) : result;
      if (
        !chunk || !chunk.modules || !chunk.ids || !chunk.ids.includes(chunkId)
      ) {
        throw new Error('Invalid common chunk ' + section);
      }
      installChunk(chunk);
    }

    if (!path) {
      load();
    } else if ($MAIN_THREAD$) {
      // import() may only be prefetching a lazy page. Wait for its shared
      // code when the page is installed, including background-initiated
      // preparation that bypasses import() on this thread.
      var handler = preloads[chunkId]
        || lynx.fetchBundle($RuntimeGlobals_publicPath$ + path, {});
      if (record[2] && promises) {
        preloads[chunkId] = handler;
      } else {
        delete preloads[chunkId];
        load(handler.wait(5)); // seconds
      }
    } else {
      // A native ResponseHandler is a thenable, not a chainable Promise.
      var promise = new Promise(function(resolve, reject) {
        lynx.fetchBundle($RuntimeGlobals_publicPath$ + path, {}).then(
          resolve,
          reject,
        );
      }).then(load).catch(function(error) {
        delete installedChunks[chunkId];
        throw error;
      });
      installedChunks[chunkId] = [null, null, promise];
      promises.push(promise);
    }
    return true;
  }
}
