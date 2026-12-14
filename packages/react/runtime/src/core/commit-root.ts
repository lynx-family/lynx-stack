// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { options } from 'preact';
import type { Component, VNode } from 'preact';

import type { CommitOwner } from './commit-context.js';
import { CATCH_ERROR, COMPONENT, PARENT_DOM, RENDER_COMPONENT, ROOT } from '../shared/render-constants.js';

// Constructors and data subscriptions run before an instance necessarily
// has a parent DOM. Track only the synchronous render, including nested roots.
const owners: CommitOwner[] = [];
export function renderingOwner(): CommitOwner | undefined {
  return owners[owners.length - 1];
}

const commitRoot: unique symbol = /* @__PURE__ */ Symbol('COMMIT_ROOT');
type CommitVNode = VNode & { [commitRoot]?: unknown };

// Suspense can clear _parentDom during a scheduled update. Keep the original
// owner on that update's vnode, so nested renders don't overwrite it.
export function captureCommitRoot(): () => void {
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const previous = options[RENDER_COMPONENT];
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const previousRoot = options[ROOT];
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const previousCatch = options[CATCH_ERROR];
  options[ROOT] = (vnode, parent) => {
    if (__BACKGROUND__) owners.push((parent as unknown as { ownerDocument: CommitOwner }).ownerDocument);
    previousRoot?.(vnode, parent);
  };
  options[CATCH_ERROR] = (error, vnode, oldVNode, info) => {
    try {
      previousCatch(error, vnode, oldVNode, info);
    } catch (unhandled) {
      // An unhandled render error skips COMMIT.
      owners.length = 0;
      throw unhandled;
    }
  };
  options[RENDER_COMPONENT] = (vnode: CommitVNode, component: Component) => {
    if (__BACKGROUND__) {
      const container = component[PARENT_DOM] as unknown as { ownerDocument: CommitOwner };
      vnode[commitRoot] = container.ownerDocument;
      owners.push(container.ownerDocument);
    }
    previous?.(vnode, component);
  };
  return () => {
    owners.length = 0;
    options[CATCH_ERROR] = previousCatch;
    if (previousRoot) options[ROOT] = previousRoot;
    else delete options[ROOT];
    if (previous) options[RENDER_COMPONENT] = previous;
    else delete options[RENDER_COMPONENT];
  };
}

export function finishRender(): void {
  owners.pop();
}

export function getCommitRoot<Root>(vnode: CommitVNode): Root {
  const container = vnode[COMPONENT]![PARENT_DOM] as unknown as { ownerDocument: Root } | null;
  return container ? container.ownerDocument : vnode[commitRoot] as Root;
}
