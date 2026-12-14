// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { options } from 'preact';
import type { Component, VNode } from 'preact';

import { COMPONENT, PARENT_DOM, RENDER_COMPONENT } from '../shared/render-constants.js';

const commitRoot: unique symbol = /* @__PURE__ */ Symbol('COMMIT_ROOT');
type CommitVNode = VNode & { [commitRoot]?: unknown };

// Suspense can clear _parentDom during a scheduled update. Keep the original
// owner on that update's vnode, so nested renders don't overwrite it.
export function captureCommitRoot(): () => void {
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const previous = options[RENDER_COMPONENT];
  options[RENDER_COMPONENT] = (vnode: CommitVNode, component: Component) => {
    if (__BACKGROUND__) {
      const container = component[PARENT_DOM] as unknown as { ownerDocument: unknown };
      vnode[commitRoot] = container.ownerDocument;
    }
    previous?.(vnode, component);
  };
  return () => {
    if (previous) options[RENDER_COMPONENT] = previous;
    else delete options[RENDER_COMPONENT];
  };
}

export function getCommitRoot<Root>(vnode: CommitVNode): Root {
  const container = vnode[COMPONENT]![PARENT_DOM] as unknown as { ownerDocument: Root } | null;
  return container ? container.ownerDocument : vnode[commitRoot] as Root;
}
