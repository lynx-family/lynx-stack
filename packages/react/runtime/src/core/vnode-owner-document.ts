// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import type { VNode } from 'preact';

import { COMPONENT, DOM, PARENT, PARENT_DOM } from '../shared/render-constants.js';

/**
 * Returns the owning document of a mounted VNode.
 * @throws If the VNode has no owning document.
 */
export function getVNodeOwnerDocument<Root>(vnode: VNode): Root {
  let dom = typeof vnode.type === 'function'
    ? vnode[COMPONENT]![PARENT_DOM]
    : vnode[DOM]!;

  // Suspense explicitly sets _parentDom to null while the component is detached.
  if (typeof vnode.type === 'function' && dom === null) {
    let parent = vnode[PARENT];
    while (parent && dom === null) {
      if (typeof parent.type === 'function') {
        dom = parent[COMPONENT]![PARENT_DOM];
      }
      parent = parent[PARENT];
    }
  }

  if (!dom || dom.ownerDocument == null) {
    throw new Error('Cannot resolve ownerDocument for VNode');
  }
  return dom.ownerDocument as Root;
}
