// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import type { VNode } from 'preact';

import { COMPONENT, PARENT, PARENT_DOM } from '../shared/render-constants.js';

export function getCommitRoot<Root>(vnode: VNode): Root {
  const container = vnode[COMPONENT]![PARENT_DOM];
  if (container) return container.ownerDocument as Root;

  // Suspense temporarily detaches the scheduled component. Walk past host
  // VNodes to the enclosing component, respecting a Portal's own container.
  let parent = vnode[PARENT]!;
  while (!parent[COMPONENT]?.[PARENT_DOM]) parent = parent[PARENT]!;
  const portal = (parent.props as { [PARENT_DOM]?: { ownerDocument: Root } })[PARENT_DOM];
  return (portal ?? parent[COMPONENT]![PARENT_DOM]!).ownerDocument as Root;
}
