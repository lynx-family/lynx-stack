// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { PatchList } from './commit.js';
import { snapshotPatchApply } from './snapshotPatchApply.js';
import { cardLifetime } from '../../../core/card-lifetime.js';
import { __pageId } from '../../snapshot/definition.js';
import { DynamicPartType } from '../../snapshot/dynamicPartType.js';
import type { SnapshotInstance } from '../../snapshot/snapshot.js';

interface HydrationState {
  pendingBtsElementHydration: boolean;
}

const hydrationState: HydrationState = /*#__PURE__*/ cardLifetime(
  'btsElementHydrationState',
  () => ({
    pendingBtsElementHydration: false,
  }),
);

export function isPendingBtsElementHydration(): boolean {
  return hydrationState.pendingBtsElementHydration;
}

export function setPendingBtsElementHydration(pending: boolean): void {
  hydrationState.pendingBtsElementHydration = pending;
}

function getElementChildren(el: FiberElement): FiberElement[] {
  const children: FiberElement[] = [];
  let child = __FirstElement(el);
  while (child) {
    children.push(child);
    child = __NextElement(child);
  }
  return children;
}

function bailoutReplaceNode(
  si: SnapshotInstance,
  existingEl: FiberElement,
): void {
  si.__elements = undefined;
  si.__element_root = undefined;
  si.ensureElements();
  __ReplaceElement(si.__element_root!, existingEl);
}

function hydrateChildrenInContainer(
  slotChildren: SnapshotInstance[],
  existingElements: FiberElement[],
  parentEl: FiberElement,
): void {
  const sharedLen = Math.min(slotChildren.length, existingElements.length);
  for (let i = 0; i < sharedLen; i++) {
    hydrateSnapshotNode(slotChildren[i]!, existingElements[i]!);
  }
  for (let i = sharedLen; i < slotChildren.length; i++) {
    const extraChild = slotChildren[i]!;
    extraChild.ensureElements();
    __AppendElement(parentEl, extraChild.__element_root!);
  }
  for (let i = sharedLen; i < existingElements.length; i++) {
    __RemoveElement(parentEl, existingElements[i]!);
  }
}

function hydrateSnapshotNode(
  si: SnapshotInstance,
  existingEl: FiberElement,
): void {
  const { slot, isListHolder, isSlotV2 } = si.__snapshot_def;

  // Lists require native list callbacks and virtualized item lifecycles;
  // locally bail out when SSR rendered a non-list fallback.
  if (isListHolder) {
    bailoutReplaceNode(si, existingEl);
    return;
  }

  const elements = bindParts(si, existingEl);
  if (!elements || slot?.some(([, index]) => !elements[index])) {
    bailoutReplaceNode(si, existingEl);
    return;
  }

  si.bindElements(elements);

  if (!slot?.length) return;
  const groups: SnapshotInstance[][] = slot.map(() => []);
  for (const [i, child] of si.childNodes.entries()) {
    const index = isSlotV2 ? child.__slotIndex : (slot.length === 1 ? 0 : i);
    groups[index]!.push(child);
  }

  for (const [index, [kind, elementIndex]] of slot.entries()) {
    const children = groups[index]!;
    const target = elements[elementIndex]!;
    if (kind === DynamicPartType.Slot) {
      // Legacy single-child slots directly occupy their parent's part.
      const child = children[0];
      if (child) {
        hydrateSnapshotNode(child, target);
        elements[elementIndex] = child.__element_root!;
      } else if (__GetTag(target) !== 'wrapper') {
        const wrapper = __CreateWrapperElement(__pageId);
        __ReplaceElement(wrapper, target);
        elements[elementIndex] = wrapper;
      }
    } else {
      // A mixed static/dynamic run gets its own wrapper part at compile time.
      // An empty BTS slot must still remove any remaining SSR children.
      hydrateChildrenInContainer(children, getElementChildren(target), target);
    }
  }
}

/**
 * The template root is element zero. The remaining IDs are scoped to this
 * snapshot by __GetTemplateParts, so nested instances can reuse the same IDs.
 * Check the snapshot ID and contiguous part numbers before binding.
 */
function bindParts(si: SnapshotInstance, root: FiberElement): FiberElement[] | undefined {
  if (si.type === null) {
    return __GetTag(root) === 'raw-text' ? [root] : undefined;
  }

  if (typeof __GetTemplateParts !== 'function') return;
  if (__GetAttributeByName(root, 'data-lynx-snapshot') !== si.type) return;
  const parts = __GetTemplateParts(root);
  if (!parts) return;

  const elements = [root];
  const count = Object.keys(parts).length;
  for (let i = 1; i <= count; i++) {
    const part = parts[i];
    if (!part) return;
    elements.push(part);
  }
  return elements;
}

/**
 * Applies the initial BTS hydration patch purely into the in-memory
 * `SnapshotInstance` tree without creating or mutating host elements.
 */
export function applyHydrationPatchIntoMemory(patchList: PatchList['patchList']): void {
  for (const { snapshotPatch, id } of patchList) {
    if (snapshotPatch) snapshotPatchApply(snapshotPatch, id, true, true);
  }
}

/**
 * Hydrates a BTS-synced `SnapshotInstance` root tree directly onto the
 * existing `<page>` element tree created from `.lynxml`, reusing existing
 * host elements in place and falling back locally on any subtree mismatch.
 */
export function hydrateSnapshotTreeWithExistingPage(
  root: SnapshotInstance,
  pageElement: FiberElement,
): void {
  root.bindElements([pageElement]);

  const rootChildren = root.childNodes;
  const existingPageChildren = getElementChildren(pageElement);
  hydrateChildrenInContainer(rootChildren, existingPageChildren, pageElement);
}
