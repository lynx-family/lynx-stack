// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { Fragment, createContext, options } from 'preact';
import type { PreactContext } from 'preact';
import { useContext } from 'preact/hooks';

import type { CommitOwner } from './commit-context.js';
import { COMPONENT, PARENT, PARENT_DOM, RENDER } from '../shared/render-constants.js';

const DataOwner: PreactContext<CommitOwner | undefined> = /* @__PURE__ */ createContext<CommitOwner | undefined>(
  undefined,
) as PreactContext<CommitOwner | undefined>;

export function useDataOwner(): CommitOwner | undefined {
  return useContext(DataOwner);
}

// Preact renders into a private Fragment at every root. Provide a stable
// document for its descendants without adding a component to the user's tree.
export function installDataOwner(): () => void {
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const previous = options[RENDER];
  options[RENDER] = vnode => {
    if (__BACKGROUND__ && !vnode[PARENT] && vnode.type === Fragment) {
      const component = vnode[COMPONENT]!;
      if (!component.getChildContext) {
        const container = component[PARENT_DOM] as unknown as { ownerDocument: CommitOwner };
        const context = {
          [DataOwner.__c]: { props: { value: container.ownerDocument }, sub() {} },
        };
        component.getChildContext = () => context;
      }
    }
    previous?.(vnode);
  };
  return () => {
    if (previous) options[RENDER] = previous;
    else delete options[RENDER];
  };
}
