// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { options } from 'preact';
import type { Component, ComponentClass, VNode } from 'preact';

import type { TraceOption } from '@lynx-js/types';

import { installPatchProfileHooks } from '../../core/debug/patchProfile.js';
import { installUpdateProfileHooks } from '../../core/debug/updateProfile.js';
import {
  COMMIT,
  COMPONENT,
  DIFF2,
  DIFFED,
  HOOKS,
  LIST,
  NEXT_VALUE,
  RENDER,
  VNODE,
} from '../../shared/render-constants.js';
import { getDisplayName } from '../../shared/utils.js';
import { globalPatchOptions } from '../lifecycle/patch/commit.js';

export function initProfileHook(): void {
  // early-exit if required profiling APIs are unavailable
  let p;
  /* v8 ignore start */
  if (
    !(p = lynx.performance)
    || typeof p.profileStart !== 'function'
    || typeof p.profileEnd !== 'function'
    || typeof p.profileMark !== 'function'
    || typeof p.profileFlowId !== 'function'
  ) {
    return;
  }
  /* v8 ignore stop */

  const profileStart = p.profileStart.bind(p);
  const profileEnd = p.profileEnd.bind(p);
  const profileMark = p.profileMark.bind(p);
  const profileFlowId = p.profileFlowId.bind(p);

  const updates = typeof __BACKGROUND__ !== 'undefined' && __BACKGROUND__
    ? installUpdateProfileHooks(profileMark, profileFlowId, component => {
      const type = component[VNODE]!.type;
      return { componentName: typeof type === 'function' ? getDisplayName(type as ComponentClass) : 'Unknown' };
    })
    : undefined;

  // Connect queued updates to their diff, commit and patch traces.
  {
    // These hot callbacks have fixed signatures; avoid collecting and spreading
    // an argument array for every host and component visited.
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const oldDiff2 = options[DIFF2];
    options[DIFF2] = (vnode, oldVNode) => {
      // We only add profiling trace for Component
      if (typeof vnode.type === 'function') {
        const profileOptions: TraceOption = {};

        if (updates) {
          const c = oldVNode[COMPONENT];
          if (c) {
            const flowId = updates.takeFlowId(c);
            if (flowId) {
              globalPatchOptions.flowIds ??= [];
              globalPatchOptions.flowIds.push(flowId);
              profileOptions.flowId = flowId;
            }
          }
        }

        profileStart(
          `ReactLynx::diff::${/* #__INLINE__ */ getDisplayName(vnode.type as ComponentClass)}`,
          profileOptions,
        );
      }
      oldDiff2?.(vnode, oldVNode);
    };

    // eslint-disable-next-line @typescript-eslint/unbound-method
    const oldDiffed = options[DIFFED];
    options[DIFFED] = vnode => {
      if (updates) {
        updates.clearConsumedFlow(vnode);
        const hooks = vnode[COMPONENT]?.[HOOKS];
        const hookList = hooks?.[LIST];

        if (Array.isArray(hookList)) {
          hookList.forEach((hookState, hookIdx: number) => {
            hookState['internalNextValue'] = hookState[NEXT_VALUE];
            // define a setter for __N to track the next value of the hook
            Object.defineProperty(hookState, NEXT_VALUE, {
              get: () => hookState['internalNextValue'],
              set: (value) => {
                hookState['internalNextValue'] = value;
                if (Array.isArray(value)) {
                  const component = hookState[COMPONENT] as Component | undefined;
                  if (component) {
                    updates.markUpdate(component, hookIdx);
                  }
                }
              },
              configurable: true,
            });
          });
        }
      }

      if (typeof vnode.type === 'function') {
        profileEnd(); // for options[DIFF2]
      }
      oldDiffed?.(vnode);
    };

    if (typeof __BACKGROUND__ !== 'undefined' && __BACKGROUND__) {
      // eslint-disable-next-line @typescript-eslint/unbound-method
      const oldCommit = options[COMMIT];
      options[COMMIT] = (vnode, commitQueue) => {
        profileStart('ReactLynx::commit', {
          ...globalPatchOptions.flowIds
            ? {
              flowId: globalPatchOptions.flowIds[0],
              flowIds: globalPatchOptions.flowIds,
            }
            : {},
        });
        oldCommit?.(vnode, commitQueue);
        profileEnd();
      };
    }
  }

  // Profile the user-provided `render`.
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const oldRender = options[RENDER];
  options[RENDER] = (vnode: VNode) => {
    if (updates) updates.clearConsumedFlow(vnode);
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const originalRender = vnode[COMPONENT]!.render;
    vnode[COMPONENT]!.render = function render(this, props, state, context) {
      profileStart(`ReactLynx::render::${/* #__INLINE__ */ getDisplayName(vnode.type as ComponentClass)}`);
      try {
        return originalRender.call(this, props, state, context);
      } finally {
        profileEnd();
        vnode[COMPONENT]!.render = originalRender;
      }
    };
    oldRender?.(vnode);
  };

  if (typeof __BACKGROUND__ !== 'undefined' && __BACKGROUND__) {
    installPatchProfileHooks(profileMark);
  }
}
