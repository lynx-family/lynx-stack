// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import type { Element, Worklet, WorkletRefImpl } from '@lynx-js/react/worklet-runtime/bindings';

import type { BackgroundSnapshotDocument } from './backgroundDocument.js';
import { workletUnRef } from './workletRef.js';
import { normalizeRefValue } from '../../core/ref.js';
import type { OrdinaryRef } from '../../core/ref.js';
import { RefProxy } from '../lifecycle/ref/delay.js';
import { withSnapshotDocument } from '../lifecycle/rootScope.js';
import type { SnapshotInstance } from '../snapshot/snapshot.js';

type RefToken = [
  refAttr: [snapshotInstanceId: number, expIndex: number],
  snapshotType: string | undefined,
];

type Ref = OrdinaryRef<RefProxy> & {
  __ref?: { value: number };
};

function unref(snapshot: SnapshotInstance, recursive: boolean): void {
  let failure: { value: unknown } | undefined;
  function visit(node: SnapshotInstance): void {
    node.__worklet_ref_set?.forEach(v => {
      if (v) {
        try {
          workletUnRef(v as Worklet | WorkletRefImpl<Element>);
        } catch (error) {
          failure ??= { value: error };
        }
      }
    });
    node.__worklet_ref_set?.clear();
    if (recursive) {
      node.childNodes.forEach(child => visit(child));
    }
  }
  visit(snapshot);
  if (failure) throw failure.value;
}

function updateRef(
  snapshot: SnapshotInstance,
  expIndex: number,
  oldValue: string | null,
  elementIndex: number,
): void {
  const value: unknown = snapshot.__values![expIndex];
  let ref;
  if (typeof value === 'string') {
    ref = value;
  } else {
    ref = `react-ref-${snapshot.__id}-${expIndex}`;
  }

  snapshot.__values![expIndex] = ref;
  if (snapshot.__elements && oldValue !== ref) {
    if (oldValue) {
      __SetAttribute(snapshot.__elements[elementIndex]!, oldValue, undefined);
    }
    if (ref) {
      __SetAttribute(snapshot.__elements[elementIndex]!, ref, 1);
    }
  }
}

function getRefFromValue(val: unknown): Ref | null {
  if (!val || (typeof val !== 'object' && typeof val !== 'function')) {
    return null;
  }
  if ('__spread' in val && 'ref' in val) {
    return ((val as { ref?: Ref | null }).ref) ?? null;
  }
  if ('__ref' in val) {
    return val as Ref;
  }
  return null;
}

function transformRef(ref: unknown): Ref | null | undefined {
  const validRef = normalizeRefValue<RefProxy>(ref);
  if (validRef === undefined || validRef === null) {
    return validRef;
  }
  if ('__ref' in validRef) {
    return validRef as Ref;
  }
  return Object.defineProperty(validRef, '__ref', { value: 1 }) as Ref;
}

function applyQueuedRefs(document: BackgroundSnapshotDocument): void {
  const refEffectQueue = document.refs;
  if (!refEffectQueue.hasPending()) {
    return;
  }
  withSnapshotDocument(document, () => {
    refEffectQueue.flush(([refAttr, snapshotType]) => new RefProxy(refAttr, snapshotType, document));
  });
}

function queueRefAttrUpdate(
  oldRef: Ref | null | undefined,
  newRef: Ref | null | undefined,
  snapshot: { readonly __id: number; readonly type?: string; readonly ownerDocument: BackgroundSnapshotDocument },
  expIndex: number,
): void {
  snapshot.ownerDocument.refs.queue(oldRef, newRef, snapshot, expIndex, [[snapshot.__id, expIndex], snapshot.type]);
}

function clearQueuedRefs(document: BackgroundSnapshotDocument): void {
  document.refs.clear();
}

/**
 * @internal
 */
export {
  queueRefAttrUpdate,
  updateRef,
  unref,
  transformRef,
  applyQueuedRefs,
  clearQueuedRefs,
  getRefFromValue,
  type Ref,
  type RefToken,
};
