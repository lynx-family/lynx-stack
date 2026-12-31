// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { options } from 'preact';
import type { Component, ComponentClass, HookState, VNode } from 'preact';

import {
  BITS,
  CATCH_ERROR,
  COMPONENT,
  COMPONENT_DIRTY,
  ENQUEUE_RENDER,
  HOOKS,
  LIST,
  NEXT_VALUE,
  VNODE,
} from '../../shared/render-constants.js';
import { getDisplayName } from '../../shared/utils.js';

interface UpdateProfile {
  onDiffed: (vnode: VNode) => void;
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
      // Profiling must not interrupt a Hook dispatch or prevent Preact from scheduling a flush.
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

  function trackHook(hook: HookState, hookIdx: number): void {
    // Only stateful Hooks dispatch updates. Keep their original positions in the Hook list.
    if (!hook[COMPONENT] || Object.prototype.hasOwnProperty.call(hook, 'internalNextValue')) return;
    hook['internalNextValue'] = hook[NEXT_VALUE];
    Object.defineProperty(hook, NEXT_VALUE, {
      configurable: true,
      get: () => hook['internalNextValue'],
      set(value) {
        hook['internalNextValue'] = value;
        // Preact writes a tuple on dispatch and clears it with undefined before rendering.
        if (Array.isArray(value)) {
          const component = hook[COMPONENT] as Component | undefined;
          if (component) markUpdate(component, hookIdx);
        }
      },
    });
  }

  function onDiffed(vnode: VNode): void {
    clearConsumedFlow(vnode);
    const hooks = vnode[COMPONENT]?.[HOOKS];
    const list = hooks && hooks[LIST];
    if (!list) return;
    for (let i = 0; i < list.length; i++) trackHook(list[i]!, i);
  }

  // eslint-disable-next-line @typescript-eslint/unbound-method
  const oldEnqueueRender = options[ENQUEUE_RENDER];
  options[ENQUEUE_RENDER] = (component: ProfiledComponent) => {
    oldEnqueueRender?.call(options, component);
    // A Hook dispatch already marked this update before Preact enqueued the component.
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

  return { onDiffed, takeFlowId, clearConsumedFlow };
}
