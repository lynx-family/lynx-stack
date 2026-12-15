// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import type { VNode } from 'preact';

import { getParentDocument } from './mount-timing.js';
import { COMPONENT, PARENT_DOM } from '../shared/render-constants.js';

// Suspense temporarily clears the scheduled component's _parentDom.
// Its enclosing boundary is still attached to the same document.
export function getCommitRoot<Root>(vnode: VNode): Root {
  const container = vnode[COMPONENT]![PARENT_DOM] as unknown as { ownerDocument: Root } | null;
  return container ? container.ownerDocument : getParentDocument(vnode) as Root;
}
