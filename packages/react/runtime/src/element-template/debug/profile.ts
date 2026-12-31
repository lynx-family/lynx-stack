// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { options } from 'preact';
import type { Component, ComponentClass, VNode } from 'preact';

import type { TraceOption } from '@lynx-js/types';

import { globalCommitContext } from '../../core/commit-context.js';
import { installPatchProfileHooks } from '../../core/debug/patchProfile.js';
import { installUpdateProfileHooks } from '../../core/debug/updateProfile.js';
import { profileEnd, profileStart } from '../../shared/profile.js';
import { COMMIT, COMPONENT, DIFF2, DIFFED, NEXT_STATE, RENDER, VNODE } from '../../shared/render-constants.js';
import { getDisplayName } from '../../shared/utils.js';

let installed = false;

export { profileEnd, profileStart };

export function initProfileHook(): void {
  if (installed) {
    return;
  }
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
  installed = true;

  const profileStart = p.profileStart.bind(p);
  const profileEnd = p.profileEnd.bind(p);
  const profileMark = p.profileMark.bind(p);
  const profileFlowId = p.profileFlowId.bind(p);

  const updates = __BACKGROUND__
    ? installUpdateProfileHooks(profileMark, profileFlowId, buildEnqueueArgs)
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
              const flowIds = globalCommitContext.flowIds
                ?? (globalCommitContext.flowIds = []);
              flowIds.push(flowId);
              profileOptions.flowId = flowId;
            }
          }
        }

        profileStart(
          `ReactLynx::diff::${/* #__INLINE__ */ getDisplayName(vnode.type as ComponentClass)}`,
          profileOptions,
        );
      }
      /* v8 ignore next */
      oldDiff2?.(vnode, oldVNode);
    };

    // eslint-disable-next-line @typescript-eslint/unbound-method
    const oldDiffed = options[DIFFED];
    options[DIFFED] = vnode => {
      if (typeof vnode.type === 'function') {
        if (updates) updates.clearConsumedFlow(vnode);
        profileEnd(); // for options[DIFF2]
      }
      oldDiffed?.(vnode);
    };

    if (__BACKGROUND__) {
      // eslint-disable-next-line @typescript-eslint/unbound-method
      const oldCommit = options[COMMIT];
      options[COMMIT] = (vnode, commitQueue) => {
        const globalFlowIds = globalCommitContext.flowIds;
        const commitProfileOptions = globalFlowIds && globalFlowIds.length > 0
          ? { flowId: globalFlowIds[0], flowIds: [...globalFlowIds] }
          : {};

        profileStart('ReactLynx::commit', commitProfileOptions);
        /* v8 ignore next */
        oldCommit?.(vnode, commitQueue);
        profileEnd();
        delete globalCommitContext.flowIds;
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

  if (__BACKGROUND__) {
    installPatchProfileHooks(profileMark);
  }
}

function buildEnqueueArgs(component: Component & { [NEXT_STATE]?: Record<string, unknown> }): Record<string, string> {
  const componentName = getDisplayName(component[VNODE]!.type as ComponentClass);
  const currentState = component.state as Record<string, unknown> | undefined;
  const nextState = component[NEXT_STATE];
  // Function components may have no state. A forced update can reuse the same object.
  if (!currentState || !nextState || currentState === nextState) return { componentName };

  const nextKeys = Object.keys(nextState);
  return {
    componentName,
    'current state keys': JSON.stringify(Object.keys(currentState)),
    'next state keys': JSON.stringify(nextKeys),
    'changed (shallow diff) state keys': JSON.stringify(nextKeys.filter(key => currentState[key] !== nextState[key])),
  };
}
