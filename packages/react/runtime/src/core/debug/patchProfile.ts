// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { options } from 'preact';
import type { Component, ComponentClass, VNode } from 'preact';

import { COMPONENT, DIFF2, DIFFED, PARENT_DOM, RENDER } from '../../shared/render-constants.js';
import { getDisplayName } from '../../shared/utils.js';

interface ProfileRoot {
  patch: readonly unknown[] | undefined;
  profiledPatchLength: number;
}

export function installPatchProfileHooks(profileMark: typeof lynx.performance.profileMark): void {
  const sample = Symbol('PATCH_SAMPLE');
  type ProfileVNode = VNode & { [sample]?: { root: ProfileRoot; length: number } };

  function capture(vnode: ProfileVNode, component: Component): void {
    // Hostless Preact containers have no Lynx patch to sample.
    const parent = component[PARENT_DOM] as { ownerDocument?: ProfileRoot } | null | undefined;
    const root = parent?.ownerDocument;
    if (root?.patch) {
      // A nested render (e.g. Portal) can drain the buffer before DIFFED.
      vnode[sample] = { root, length: root.profiledPatchLength + root.patch.length };
    }
  }

  // Capture updates before a potential bailout. On mount Preact only assigns
  // the component's parent DOM just before RENDER.
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const oldDiff2 = options[DIFF2];
  options[DIFF2] = (vnode: ProfileVNode, oldVNode) => {
    const component = oldVNode[COMPONENT];
    if (component) capture(vnode, component);
    oldDiff2?.(vnode, oldVNode);
  };
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const oldRender = options[RENDER];
  options[RENDER] = (vnode: ProfileVNode) => {
    if (!vnode[sample]) capture(vnode, vnode[COMPONENT]!);
    oldRender?.(vnode);
  };
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const oldDiffed = options[DIFFED];
  options[DIFFED] = (vnode: ProfileVNode) => {
    const before = vnode[sample];
    if (before) {
      delete vnode[sample];
      const { root, length } = before;
      if (root.patch && length === root.profiledPatchLength + root.patch.length) {
        profileMark('ReactLynx::diffFinishNoPatch', {
          args: { componentName: getDisplayName(vnode.type as ComponentClass) },
        });
      }
    }
    oldDiffed?.(vnode);
  };
}
