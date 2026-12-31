// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { options } from 'preact';
import type { Component, ComponentClass, VNode } from 'preact';

import { BITS, CATCH_ERROR, COMPONENT, COMPONENT_DIRTY, ENQUEUE_RENDER, VNODE } from '../../shared/render-constants.js';
import { getDisplayName } from '../../shared/utils.js';

interface UpdateProfile {
  markUpdate: (component: Component, hookIdx: number) => void;
  takeFlowId: (component: Component) => number | undefined;
  clearConsumedFlow: (vnode: VNode) => void;
}

export function installUpdateProfileHooks(
  profileMark: typeof lynx.performance.profileMark,
  profileFlowId: typeof lynx.performance.profileFlowId,
): UpdateProfile {
  const sFlowID = Symbol('FLOW_ID');
  type ProfiledComponent = Component & { [sFlowID]?: number };

  function markUpdate(component: ProfiledComponent, hookIdx?: number): void {
    try {
      const type = component[VNODE]!.type;
      const args: Record<string, string> = {
        componentName: typeof type === 'function' ? getDisplayName(type as ComponentClass) : 'Unknown',
      };
      if (hookIdx !== undefined) args['hookIdx'] = String(hookIdx);
      const name = hookIdx === undefined ? 'ReactLynx::enqueueRender' : 'ReactLynx::hooks::setState';
      const flowId = component[sFlowID] ?? profileFlowId();
      profileMark(name, { flowId, args });
      component[sFlowID] = flowId;
    } catch {
      // Preact has queued the component but has yet to schedule the flush.
      // A profiling failure must not interrupt scheduling.
    }
  }

  function takeFlowId(component: ProfiledComponent): number | undefined {
    const flowId = component[sFlowID];
    if (flowId !== undefined) delete component[sFlowID];
    return flowId;
  }

  // Preact can consume an update within the current diff. Check before render
  // (including synchronous Hook rerenders) and after a shouldComponentUpdate bailout.
  function clearConsumedFlow(vnode: VNode): void {
    const component = vnode[COMPONENT];
    if (component && !(component[BITS] & COMPONENT_DIRTY)) takeFlowId(component);
  }

  // eslint-disable-next-line @typescript-eslint/unbound-method
  const oldEnqueueRender = options[ENQUEUE_RENDER];
  options[ENQUEUE_RENDER] = (component: ProfiledComponent) => {
    oldEnqueueRender?.call(options, component);
    // Snapshot records the Hook index before Preact enqueues the component.
    if (component[sFlowID] === undefined) markUpdate(component);
  };

  // eslint-disable-next-line @typescript-eslint/unbound-method
  const oldCatchError = options[CATCH_ERROR];
  options[CATCH_ERROR] = (...args) => {
    const [, vnode, oldVNode] = args;
    // Only a failed diff passes oldVNode. Leave the boundary's own update intact.
    if (oldVNode && vnode[COMPONENT]) takeFlowId(vnode[COMPONENT]);
    oldCatchError.apply(options, args);
  };

  // eslint-disable-next-line @typescript-eslint/unbound-method
  const oldUnmount = options.unmount;
  options.unmount = vnode => {
    if (vnode[COMPONENT]) takeFlowId(vnode[COMPONENT]);
    oldUnmount?.call(options, vnode);
  };

  return { markUpdate, takeFlowId, clearConsumedFlow };
}
