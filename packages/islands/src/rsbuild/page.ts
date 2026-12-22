// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { LynxXMLElementNode } from '@lynx-js/lynx-xml/parser';
import { lowerLynxXMLView } from '@lynx-js/lynx-xml/transform';

export function transformIslandPage(
  page: LynxXMLElementNode,
  script: string,
  file: string,
): string {
  const result = lowerLynxXMLView(page);
  if (!result.success) throw new Error(`${file}: ${result.message}`);
  if (!script.trim()) {
    script = 'module.exports.create = function () { return {}; };';
  }
  // Save the handles before appending: mountIsland calls dispose on a
  // partial mount, even if the user's render never received its context.
  return script + `\n;(function (create) {
  if (typeof create !== "function") throw new Error("LynXML Island <page> requires a create function");
  module.exports.create = function () {
    var renderer = create.call(this);
    var container, root;
    return {
      render: function (context, props) {
        container = context.container;
        root = ${result.script}(context.pageId);
        __AppendElement(container, root);
        if (renderer.render) {
          return renderer.render(Object.assign({}, context, { root: root }), props);
        }
      },
      update: function (props) {
        if (renderer.update) return renderer.update(props);
      },
      onBackgroundReady: renderer.onBackgroundReady && function (props) {
        return renderer.onBackgroundReady(props);
      },
      dispose: function () {
        try {
          if (renderer.dispose) return renderer.dispose();
        } finally {
          var parent = root && __GetParent(root);
          if (parent && __ElementIsEqual(parent, container)) {
            __RemoveElement(container, root);
          }
        }
      }
    };
  };
})(module.exports.create);`;
}
