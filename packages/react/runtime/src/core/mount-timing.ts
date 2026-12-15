// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { options } from 'preact';
import type { VNode } from 'preact';

import { COMPONENT, DIFF2, PARENT, PARENT_DOM } from '../shared/render-constants.js';

interface Container {
  ownerDocument: unknown;
}

// Host VNodes don't expose their DOM until their children finish diffing.
// The enclosing component (at least the root Fragment) already has it.
export function getParentDocument(vnode: VNode): unknown {
  let parent = vnode[PARENT]!;
  while (!parent[COMPONENT]?.[PARENT_DOM]) parent = parent[PARENT]!;
  const portal = (parent.props as { [PARENT_DOM]?: Container })[PARENT_DOM];
  return (portal ?? parent[COMPONENT]![PARENT_DOM] as unknown as Container).ownerDocument;
}

export const skipPageTiming: unique symbol = /* @__PURE__ */ Symbol('skipPageTiming');

// Preact calls constructors and componentWillMount before assigning _parentDom.
// Isolate only independent class mounts. Never modify the caller's props,
// which may be frozen or reused in another root.
export function installMountTiming(isPage: (document: unknown) => boolean): void {
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const previous = options[DIFF2];
  options[DIFF2] = (vnode, oldVNode) => {
    previous?.(vnode, oldVNode);
    if (
      !__BACKGROUND__ || oldVNode[COMPONENT] || typeof vnode.type !== 'function'
      || !(vnode.type.prototype as { render?: unknown } | undefined)?.render
    ) {
      return;
    }
    if (!isPage(getParentDocument(vnode))) {
      vnode.props = Object.defineProperty({ ...vnode.props }, skipPageTiming, { value: true });
    } else if ((vnode.props as { [skipPageTiming]?: boolean })[skipPageTiming]) {
      vnode.props = { ...vnode.props };
    }
  };
}
