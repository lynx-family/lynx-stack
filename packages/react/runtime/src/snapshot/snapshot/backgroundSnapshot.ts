// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/**
 * Background snapshot implementation that runs in the background thread.
 *
 * This is the mirror of main thread's {@link SnapshotInstance}:
 */

import type { Worklet } from '@lynx-js/react/worklet-runtime/bindings';

import { DEFAULT_ENTRY_NAME } from './constants.js';
import { createCloneSnapshot, createRuntimeSnapshot, snapshotManager } from './definition.js';
import type { Snapshot } from './definition.js';
import { DynamicPartType } from './dynamicPartType.js';
import { getListItemPlatformInfoFromIndexedValue } from './platformInfo.js';
import type { PlatformInfo } from './platformInfo.js';
import { reconstructInstanceTree } from './reconstructInstanceTree.js';
import { clearQueuedRefs, getRefFromValue, queueRefAttrUpdate } from './ref.js';
import type { Ref, RefToken } from './ref.js';
import type { SnapshotCreator } from './snapshotCreatorMap.js';
import {
  setOnDevSnapshotCreated,
  setSnapshotCreatorMap,
  snapshotCreatorMap,
  snapshotCreatorRuntime,
} from './snapshotCreatorMap.js';
import { createSnapshotTextNode } from './snapshotDocument.js';
import { hydrationMap } from './snapshotInstanceHydrationMap.js';
import { transformSpread } from './spread.js';
import type { SerializedSnapshotInstance } from './types.js';
import { isCloneSnapshot, isCompiledSnapshot, traverseSnapshotInstance } from './utils.js';
import { CommitContext } from '../../core/commit-context.js';
import { isDirectOrDeepEqual } from '../../core/deep-equal.js';
import { createPageTiming } from '../../core/performance.js';
import type { PageTiming } from '../../core/performance.js';
import { OrdinaryRefEffectQueue } from '../../core/ref.js';
import { profileEnd, profileStart } from '../../shared/profile.js';
import type { RunWorkletCtxData } from '../../worklet-runtime/bindings/events.js';
import type { JsFnHandle } from '../../worklet-runtime/bindings/types.js';
import { clearSnapshotVNodeSource, getSnapshotVNodeSource, moveSnapshotVNodeSource } from '../debug/vnodeSource.js';
import { prepareGestureForCommit } from '../gesture/processGestureBackground.js';
import type { GestureKind } from '../gesture/types.js';
import type { SnapshotRootEvent } from '../lifecycle/event/rootEvents.js';
import type { PatchList, PatchOptions } from '../lifecycle/patch/commit.js';
import { SnapshotOperation } from '../lifecycle/patch/snapshotPatch.js';
import type { SnapshotPatch } from '../lifecycle/patch/snapshotPatch.js';
import type { RefProxy } from '../lifecycle/ref/delay.js';
import { clearPendingPortalInsertBefore } from '../lynx/portalsPending.js';
import { diffArrayAction, diffArrayLepus } from '../renderToOpcodes/hydrate.js';
import { onPostWorkletCtx } from '../worklet/ctx.js';

/**
 * Background snapshot instance manager that manages all background snapshot instances.
 */
export const backgroundSnapshotInstanceManager: {
  nextId: number;
  values: Map<number, BackgroundSnapshotInstance>;
  clear(): void;
  updateId(id: number, newId: number): void;
  getValueBySign(str: string): unknown;
} = {
  nextId: 0,
  values: /* @__PURE__ */ new Map<number, BackgroundSnapshotInstance>(),
  clear() {
    // not resetting `nextId` to prevent id collision
    for (const node of this.values.values()) node.ownerDocument.nodes.delete(node);
    this.values.clear();
    if (__DEV__) {
      clearSnapshotVNodeSource();
    }
  },
  updateId(id: number, newId: number) {
    const values = this.values;
    const si = values.get(id)!;
    // For PreactDevtools, on first hydration,
    // PreactDevtools can get the real snapshot instance id in main-thread
    if (__DEV__ && __BACKGROUND__) {
      lynx.getJSModule('GlobalEventEmitter').emit('onBackgroundSnapshotInstanceUpdateId', [
        {
          backgroundSnapshotInstance: si,
          oldId: id,
          newId,
        },
      ]);
    }
    values.delete(id);
    values.set(newId, si);
    si.__id = newId;
    if (__DEV__) {
      moveSnapshotVNodeSource(id, newId);
    }
  },
  getValueBySign(str: string): unknown {
    const res = str?.split(':');
    if (!res || (res.length != 2 && res.length != 3)) {
      throw new Error('Invalid ctx format: ' + str);
    }
    const id = Number(res[0]);
    const expIndex = Number(res[1]);
    const ctx = this.values.get(id);
    if (!ctx) {
      return null;
    }
    /**
     * 1. normal event
     *  `${ctx.__id}:${expIndex}:${spreadKey}`
     * 2. defer list event
     *   ${ctx.__id}:__extraProps:onRecycleComponent`
     *   ${ctx.__id}:__extraProps:onComponentAtIndex`
     */
    const spreadKey = res[2];
    if (res[1] === '__extraProps') {
      if (spreadKey) {
        return ctx.__extraProps![spreadKey];
      }
      throw new Error('unreachable');
    } else {
      if (spreadKey) {
        return (ctx.__values![expIndex] as { [spreadKey]: unknown })[spreadKey];
      } else {
        return ctx.__values![expIndex];
      }
    }
  },
};

function prepareWorkletForCommit(worklet: Worklet, document: BackgroundSnapshotRoot): Worklet | null {
  // Copy-on-commit: do not mutate the background-side worklet ctx.
  // `_execId` is injected into the payload object that will be sent to the main thread.
  return onPostWorkletCtx({ ...(worklet as unknown as Record<string, unknown>) } as Worklet, document);
}

function prepareSpreadForCommit(
  spread: Record<string, unknown>,
  oldSpread: Record<string, unknown> | undefined,
  ownerDocument: BackgroundSnapshotRoot,
): Record<string, unknown> {
  let committed: Record<string, unknown> | undefined;
  for (const key in spread) {
    const v = spread[key];
    if (key === '__lynx_timing_flag' && oldSpread?.[key] != v) {
      ownerDocument.timing?.enableTimestamps();
    }
    if (!v || typeof v !== 'object') {
      continue;
    }
    const valueRecord = v as Record<string, unknown>;
    let committedValue: unknown;
    if ('_wkltId' in valueRecord) {
      committedValue = prepareWorkletForCommit(v as Worklet, ownerDocument);
    } else if ('__isGesture' in valueRecord) {
      committedValue = prepareGestureForCommit(v as GestureKind, ownerDocument);
    } else {
      continue;
    }

    committed ??= { ...spread };
    committed[key] = committedValue;
  }
  return committed ?? spread;
}

const OWNER_DOCUMENT = /* @__PURE__ */ Symbol('ownerDocument');

export class BackgroundSnapshotInstance {
  get ownerDocument(): BackgroundSnapshotRoot {
    return (this as unknown as { [OWNER_DOCUMENT]: BackgroundSnapshotRoot })[OWNER_DOCUMENT];
  }

  constructor(public type: string, ownerDocument: BackgroundSnapshotRoot = pageSnapshotRoot) {
    (this as unknown as { [OWNER_DOCUMENT]: BackgroundSnapshotRoot })[OWNER_DOCUMENT] = ownerDocument;
    // Suspense uses 'div'
    if (!snapshotManager.values.has(type) && type !== 'div') {
      if (snapshotCreatorMap[type]) {
        snapshotCreatorMap[type](type, snapshotCreatorRuntime);
      } else if (isCloneSnapshot(type)) {
        createCloneSnapshot(type);
      } else if (isCompiledSnapshot(type)) {
        throw new Error('BackgroundSnapshot not found: ' + type);
      } else {
        // add runtime snapshot to backgroundSnapshotInstanceManager
        createRuntimeSnapshot(type);
      }
    }
    this.__snapshot_def = snapshotManager.values.get(type)!;
    const id = this.__id = backgroundSnapshotInstanceManager.nextId += 1;
    backgroundSnapshotInstanceManager.values.set(id, this);
    ownerDocument.nodes.add(this);

    ownerDocument.patch?.push(SnapshotOperation.CreateElement, type, id);
  }

  __id: number;
  __values: unknown[] | undefined;
  __snapshot_def: Snapshot;
  __listItemPlatformInfo?: PlatformInfo;
  __extraProps?: Record<string, unknown> | undefined;
  __slotIndex: number = 0;
  private __listItemPlatformInfoIndex?: number;

  private __parent: BackgroundSnapshotInstance | null = null;
  private __firstChild: BackgroundSnapshotInstance | null = null;
  private __lastChild: BackgroundSnapshotInstance | null = null;
  private __previousSibling: BackgroundSnapshotInstance | null = null;
  private __nextSibling: BackgroundSnapshotInstance | null = null;
  private __removed_from_tree?: boolean;

  get parentNode(): BackgroundSnapshotInstance | null {
    return this.__parent;
  }

  get nextSibling(): BackgroundSnapshotInstance | null {
    return this.__nextSibling;
  }

  // get isConnected() {
  //   return !!this.__parent;
  // }

  // contains(child: BackgroundSnapshotInstance): boolean {
  //   return child.parentNode === this;
  // }

  // Preact 11's `removeNode` calls `node.remove()` instead of
  // `parentNode.removeChild(node)`.
  remove(): void {
    this.parentNode?.removeChild(this);
  }

  // This will be called in `lazy`/`Suspense`.
  appendChild(child: BackgroundSnapshotInstance): void {
    return this.insertBefore(child);
  }

  insertBefore(
    node: BackgroundSnapshotInstance,
    beforeNode?: BackgroundSnapshotInstance,
  ): void {
    if (node.__removed_from_tree) {
      node.__removed_from_tree = false;
      traverseSnapshotInstance(node, child => {
        backgroundSnapshotInstanceManager.values.set(child.__id, child);
        child.ownerDocument.nodes.add(child);
      });
      // This is only called by `lazy`/`Suspense` through `appendChild` so beforeNode is always undefined.
      /* v8 ignore next */
      reconstructInstanceTree([node], this.__id, beforeNode?.__id);
    } else {
      this.ownerDocument.patch?.push(
        SnapshotOperation.InsertBefore,
        this.__id,
        node.__id,
        beforeNode?.__id,
        node.__slotIndex,
      );
    }

    // If the node already has a parent, remove it from its current parent
    const p = node.__parent;
    if (p) {
      if (node.__previousSibling) {
        node.__previousSibling.__nextSibling = node.__nextSibling;
      } else {
        p.__firstChild = node.__nextSibling;
      }

      if (node.__nextSibling) {
        node.__nextSibling.__previousSibling = node.__previousSibling;
      } else {
        p.__lastChild = node.__previousSibling;
      }
    }

    // If beforeNode is not provided, add the new node as the last child
    if (beforeNode) {
      // If beforeNode is provided, insert the new node before beforeNode
      if (beforeNode.__previousSibling) {
        beforeNode.__previousSibling.__nextSibling = node;
        node.__previousSibling = beforeNode.__previousSibling;
      } else {
        this.__firstChild = node;
        node.__previousSibling = null;
      }
      beforeNode.__previousSibling = node;
      node.__nextSibling = beforeNode;
      node.__parent = this;
    } else {
      if (this.__lastChild) {
        this.__lastChild.__nextSibling = node;
        node.__previousSibling = this.__lastChild;
      } else {
        this.__firstChild = node;
        node.__previousSibling = null;
      }
      this.__lastChild = node;
      node.__parent = this;
      node.__nextSibling = null;
    }
  }

  removeChild(node: BackgroundSnapshotInstance): void {
    const doc = this.ownerDocument;
    doc.patch?.push(
      SnapshotOperation.RemoveChild,
      this.__id,
      node.__id,
    );
    node.__removed_from_tree = true;

    if (node.__parent !== this) {
      throw new Error('The node to be removed is not a child of this node.');
    }

    if (node.__previousSibling) {
      node.__previousSibling.__nextSibling = node.__nextSibling;
    } else {
      this.__firstChild = node.__nextSibling;
    }

    if (node.__nextSibling) {
      node.__nextSibling.__previousSibling = node.__previousSibling;
    } else {
      this.__lastChild = node.__previousSibling;
    }

    node.__parent = null;
    node.__previousSibling = null;
    node.__nextSibling = null;

    traverseSnapshotInstance(node, instance => {
      if (instance.__values) {
        instance.__snapshot_def.refAndSpreadIndexes?.forEach(index => {
          const ref = getRefFromValue(instance.__values![index]);
          if (ref) {
            queueRefAttrUpdate(ref, null, instance, index);
          }
        });
      }
    });

    doc.removals.push(node.__id);
  }

  tearDown(): void {
    // Suspense may still retain this detached tree after its lookup entries expire.
    // Keep its logical links so a later appendChild can reconstruct every descendant.
    traverseSnapshotInstance(this, v => {
      backgroundSnapshotInstanceManager.values.delete(v.__id);
      v.ownerDocument.nodes.delete(v);
    });
  }

  get childNodes(): BackgroundSnapshotInstance[] {
    const nodes: BackgroundSnapshotInstance[] = [];
    let node = this.__firstChild;
    while (node) {
      nodes.push(node);
      node = node.__nextSibling;
    }
    return nodes;
  }

  setAttribute(key: string | number, value: unknown): void {
    if (typeof __PROFILE__ !== 'undefined' && __PROFILE__) {
      profileStart('ReactLynx::BSI::setAttribute');
    }
    const snapshotPatch = this.ownerDocument.patch;
    if (key === 'values') {
      if (snapshotPatch) {
        const oldValues = this.__values;
        if (oldValues) {
          for (let index = 0; index < (value as unknown[]).length; index++) {
            const { needUpdate, valueToCommit } = this.setAttributeImpl(
              (value as unknown[])[index],
              oldValues[index],
              index,
            );
            if (needUpdate) {
              snapshotPatch.push(
                SnapshotOperation.SetAttribute,
                this.__id,
                index,
                valueToCommit,
              );
            }
          }
        } else {
          const patch = [];
          const length = (value as unknown[]).length;
          for (let index = 0; index < length; ++index) {
            const { valueToCommit } = this.setAttributeImpl((value as unknown[])[index], null, index);
            patch[index] = valueToCommit;
          }
          snapshotPatch.push(
            SnapshotOperation.SetAttributes,
            this.__id,
            patch,
          );
        }
      } else {
        this.__snapshot_def.refAndSpreadIndexes?.forEach((index) => {
          // In first render, this.__values is undefined.
          // In next rerenders before hydration, this.__values is not undefined.
          const oldValue: unknown = this.__values?.[index];
          const v = (value as unknown[])[index];
          queueRefAttrUpdate(getRefFromValue(oldValue), getRefFromValue(v), this, index);
        });
      }
      this.__values = value as unknown[];
      this.syncListItemPlatformInfo();
      if (typeof __PROFILE__ !== 'undefined' && __PROFILE__) {
        profileEnd();
      }
      return;
    }

    if (typeof key === 'string') {
      if (key === '__listItemPlatformInfoIndex') {
        this.__listItemPlatformInfoIndex = value as number;
        this.syncListItemPlatformInfo();
        if (typeof __PROFILE__ !== 'undefined' && __PROFILE__) {
          profileEnd();
        }
        return;
      }
      if (key === '__listItemPlatformInfo') {
        this.__listItemPlatformInfo = value as PlatformInfo;
        if (typeof __PROFILE__ !== 'undefined' && __PROFILE__) {
          profileEnd();
        }
        return;
      }
      (this.__extraProps ??= {})[key] = value;
    } else {
      // old path (`this.setAttribute(0, xxx)`)
      // is reserved as slow path
      (this.__values ??= [])[key] = value;
      this.syncListItemPlatformInfo();
    }
    snapshotPatch?.push(
      SnapshotOperation.SetAttribute,
      this.__id,
      key,
      value,
    );
    if (typeof __PROFILE__ !== 'undefined' && __PROFILE__) {
      profileEnd();
    }
  }

  private syncListItemPlatformInfo(): void {
    if (this.__listItemPlatformInfoIndex === undefined || !this.__values) {
      return;
    }
    const index = this.__listItemPlatformInfoIndex;
    this.__listItemPlatformInfo = getListItemPlatformInfoFromIndexedValue(
      this.__values[index],
      this.__snapshot_def.refAndSpreadIndexes?.includes(index),
    );
  }

  private setAttributeImpl(newValue: unknown, oldValue: unknown, index: number): {
    needUpdate: boolean;
    valueToCommit: unknown;
  } {
    if (!newValue) {
      const oldRef = getRefFromValue(oldValue);
      if (oldRef) {
        queueRefAttrUpdate(oldRef, null, this, index);
      }
      return { needUpdate: oldValue !== newValue, valueToCommit: newValue };
    }

    const newType = typeof newValue;
    if (newType === 'object') {
      const newValueObj = newValue as Record<string, unknown>;
      if ('__spread' in newValueObj) {
        const oldSpread = (oldValue as { __spread?: Record<string, unknown> } | undefined)?.__spread;
        const newSpread = transformSpread(this, index, newValueObj);
        const needUpdate = !isDirectOrDeepEqual(oldSpread, newSpread);
        // use __spread to cache the transform result for next diff
        newValueObj['__spread'] = newSpread;
        queueRefAttrUpdate(
          oldSpread && ((oldValue as { ref?: Ref }).ref),
          newValueObj['ref'] as Ref,
          this,
          index,
        );
        return {
          needUpdate,
          valueToCommit: needUpdate
            ? prepareSpreadForCommit(newSpread, oldSpread, this.ownerDocument)
            : newSpread,
        };
      }
      if ('__ref' in newValueObj) {
        queueRefAttrUpdate(oldValue as Ref, newValueObj as unknown as Ref, this, index);
        return { needUpdate: false, valueToCommit: 1 };
      }
      if ('_wkltId' in newValueObj) {
        // Worklet ctx can be stable across rerenders (e.g. memoized by the user).
        // In that case we should NOT re-register / re-send it, otherwise `_execId` churn
        // will cause unnecessary patches.
        const needUpdate = oldValue !== newValue;
        return {
          needUpdate,
          valueToCommit: needUpdate ? prepareWorkletForCommit(newValueObj as Worklet, this.ownerDocument) : newValue,
        };
      }
      if ('__isGesture' in newValueObj) {
        // Gestures are large objects; if the reference is stable, avoid reprocessing and patching.
        const needUpdate = oldValue !== newValue;
        return {
          needUpdate,
          valueToCommit: needUpdate
            ? prepareGestureForCommit(newValueObj as unknown as GestureKind, this.ownerDocument)
            : newValue,
        };
      }
      if ('__ltf' in newValueObj) {
        // __lynx_timing_flag
        if (
          (oldValue as { __ltf?: unknown } | undefined)?.__ltf != newValueObj['__ltf']
          && this.ownerDocument.timing?.enableTimestamps()
        ) {
          return { needUpdate: true, valueToCommit: newValue };
        }
        return { needUpdate: false, valueToCommit: newValue };
      }
      return { needUpdate: !isDirectOrDeepEqual(oldValue, newValue), valueToCommit: newValue };
    }
    if (newType === 'function') {
      if ((newValue as { __ref?: unknown }).__ref) {
        queueRefAttrUpdate(oldValue as Ref, newValue as Ref, this, index);
        return { needUpdate: false, valueToCommit: 1 };
      }
      /* event */
      return { needUpdate: !oldValue, valueToCommit: 1 };
    }
    return { needUpdate: oldValue !== newValue, valueToCommit: newValue };
  }
}

/**
 * Normalized patch payload dispatched by a {@link BackgroundSnapshotRoot}.
 */
export interface RootPatchPayload {
  readonly id: number;
  readonly snapshotPatch: SnapshotPatch;
  readonly isHydration: boolean;
  readonly patchList: PatchList;
  readonly patchOptions: PatchOptions;
}

export interface BackgroundSnapshotRootOptions {
  dispatchPatch?: (payload: RootPatchPayload, onApplied: () => void) => void;
  timing?: PageTiming;
  commitMode?: 'native' | 'ordered';
}

// Kept standalone rather than extending `SnapshotDocument` so bundlers can
// prove `pageSnapshotRoot` side-effect-free and tree-shake `BackgroundSnapshot*`
// out of main-thread bundles.
export class BackgroundSnapshotRoot {
  readonly dispatchPatch: BackgroundSnapshotRootOptions['dispatchPatch'];
  readonly timing: PageTiming | undefined;
  disposed = false;
  reloadVersion = 0;
  readonly events: SnapshotRootEvent[] = [];
  readonly afterApplyTasks: JsFnHandle[] = [];
  readonly commitMode: 'native' | 'ordered';
  requestCommit: (() => void) | undefined;
  readonly mainThreadCalls: RunWorkletCtxData[] = [];
  readonly functionReturnIds: Set<number> = new Set();
  readonly backgroundContextIds: Set<number> = new Set();
  uiReady = false;
  readonly uiOps: (() => void)[] = [];
  readonly nodes: Set<BackgroundSnapshotInstance> = new Set();
  readonly hydrationIds: Set<number> = new Set();
  readonly refs: OrdinaryRefEffectQueue<RefProxy, RefToken> = new OrdinaryRefEffectQueue();
  readonly commit: CommitContext = new CommitContext();
  profiledPatchLength = 0;
  patch: SnapshotPatch | undefined;
  removals: number[] = [];
  readonly portalInserts: unknown[] = [];
  readonly commitTasks: Map<number, () => void> = new Map();

  constructor(options?: BackgroundSnapshotRootOptions) {
    this.dispatchPatch = options?.dispatchPatch;
    this.timing = options?.timing;
    this.commitMode = options?.commitMode ?? 'native';
  }

  shouldStartUpdatePipeline(): boolean {
    return this.patch !== undefined;
  }

  createElement(type: string): BackgroundSnapshotInstance {
    return new BackgroundSnapshotInstance(type, this);
  }

  createElementNS(_namespace: string | null, type: string): BackgroundSnapshotInstance {
    return this.createElement(type);
  }

  createTextNode(text: string | number): BackgroundSnapshotInstance {
    return createSnapshotTextNode(this, text);
  }

  takePatch(): SnapshotPatch | undefined {
    const patch = this.patch;
    if (patch) {
      this.profiledPatchLength += patch.length;
      this.patch = [];
    }
    return patch;
  }

  takeRemovals(): number[] {
    const removals = this.removals;
    this.removals = [];
    return removals;
  }

  reset(): void {
    this.uiReady = false;
    this.uiOps.length = 0;
    this.refs.clear();
    this.hydrationIds.clear();
    this.commit.reset();
    this.timing?.resetTimingState();
    this.patch = undefined;
    this.removals = [];
    this.portalInserts.length = 0;
    this.commitTasks.clear();
  }
}

// Keep timing creation inside the pure call so the main-thread bundle can
// drop the whole page root without evaluating constructor arguments.
function createPageSnapshotRoot(): BackgroundSnapshotRoot {
  return new BackgroundSnapshotRoot({ timing: createPageTiming() });
}

export const pageSnapshotRoot: BackgroundSnapshotRoot = /* @__PURE__ */ createPageSnapshotRoot();

if (__DEV__ && __JS__) {
  const devOnlySentSnapshots = new Set<string>();
  setSnapshotCreatorMap(
    new Proxy(snapshotCreatorMap, {
      set(target, prop: string, value: SnapshotCreator) {
        // The page's HMR registration only emits after its first screen.
        // Standalone bundle creators (URL-prefixed keys) are available on both threads.
        if (pageSnapshotRoot.patch && !prop.includes(':')) {
          pageSnapshotRoot.patch.push(
            SnapshotOperation.DEV_ONLY_AddSnapshot,
            prop,
            value.toString(),
          );
          devOnlySentSnapshots.add(prop);
        } else {
          devOnlySentSnapshots.delete(prop);
        }
        target[prop] = value;
        return true;
      },
    }),
  );
  setOnDevSnapshotCreated((uniqID, entryName) => {
    // For Lazy Bundle, their entryName is not DEFAULT_ENTRY_NAME.
    // We need to set the entryName correctly for HMR.
    if (
      pageSnapshotRoot.patch
      && entryName !== DEFAULT_ENTRY_NAME
      // `uniqID` will be `https://example.com/main.lynx.bundle:__snapshot_835da_eff1e_1` when loading a standalone lazy bundle after hydration.
      && !uniqID.includes(':')
      && devOnlySentSnapshots.has(uniqID)
    ) {
      pageSnapshotRoot.patch.push(
        SnapshotOperation.DEV_ONLY_SetSnapshotEntryName,
        uniqID,
        entryName,
      );
      devOnlySentSnapshots.delete(uniqID);
    }
  });
}

export function hydrate(
  before: SerializedSnapshotInstance,
  after: BackgroundSnapshotInstance,
): SnapshotPatch {
  const shouldProfile = typeof __PROFILE__ !== 'undefined' && __PROFILE__;
  if (shouldProfile) {
    profileStart('ReactLynx::BSI::hydrate');
  }
  try {
    const root = after.ownerDocument;
    const snapshotPatch: SnapshotPatch = root.patch = [];

    const helper = (
      before: SerializedSnapshotInstance,
      after: BackgroundSnapshotInstance,
    ) => {
      hydrationMap.set(after.__id, before.id);
      root.hydrationIds.add(after.__id);
      backgroundSnapshotInstanceManager.updateId(after.__id, before.id);
      // handle value by index
      after.__values?.forEach((value: unknown, index) => {
        // render with different root would cause different values length
        const old: unknown = before.values?.[index];

        if (value) {
          if (typeof value === 'object') {
            if ('__spread' in value) {
              // `value.__spread` my contain event ids using snapshot ids before hydration. Remove it.
              delete value.__spread;
              const __spread = transformSpread(after, index, value);
              // Cache a clean spread for future diffs. For the patch payload, create a committed copy
              // with runtime fields (e.g. `_execId`) injected.
              (after.__values![index]! as Record<string, unknown>)['__spread'] = __spread;
              value = prepareSpreadForCommit(__spread, old as Record<string, unknown> | undefined, root);
            } else if ('__ref' in value) {
              // skip patch
              value = old;
            } else if ('_wkltId' in value) {
              value = prepareWorkletForCommit(value as Worklet, root);
            } else if ('__isGesture' in value) {
              value = prepareGestureForCommit(value as GestureKind, root);
            }
          } else if (typeof value === 'function') {
            if ('__ref' in value) {
              // skip patch
              value = old;
            } else {
              value = `${after.__id}:${index}:`;
            }
          }
        }

        if (!isDirectOrDeepEqual(value, old)) {
          if (value === undefined && old === null) {
            // This is a workaround for the case where we set an attribute to `undefined` in the main thread,
            // but the old value becomes `null` during JSON serialization.
            // In this case, we should not patch the value.
          } else {
            if (shouldProfile) {
              profileStart('ReactLynx::hydrate::setAttribute', {
                args: {
                  id: String(after.__id),
                  snapshotType: String(after.type),
                  source: getSnapshotVNodeSource(after.__id) ?? '',
                  dynamicPartIndex: String(index),
                  valueType: value === null ? 'null' : typeof value,
                },
              });
              try {
                snapshotPatch.push(
                  SnapshotOperation.SetAttribute,
                  after.__id,
                  index,
                  value,
                );
              } finally {
                profileEnd();
              }
            } else {
              snapshotPatch.push(
                SnapshotOperation.SetAttribute,
                after.__id,
                index,
                value,
              );
            }
          }
        }
      });

      // handle extraProps as attributes and set by key
      if (after.__extraProps) {
        for (const key in after.__extraProps) {
          const value = after.__extraProps[key];
          const old = before.extraProps?.[key];
          if (!isDirectOrDeepEqual(value, old)) {
            if (shouldProfile) {
              profileStart('ReactLynx::hydrate::setAttribute', {
                args: {
                  id: String(after.__id),
                  snapshotType: String(after.type),
                  source: getSnapshotVNodeSource(after.__id) ?? '',
                  dynamicPartIndex: key,
                  valueType: value === null ? 'null' : typeof value,
                },
              });
              try {
                snapshotPatch.push(
                  SnapshotOperation.SetAttribute,
                  after.__id,
                  key,
                  value,
                );
              } finally {
                profileEnd();
              }
            } else {
              snapshotPatch.push(
                SnapshotOperation.SetAttribute,
                after.__id,
                key,
                value,
              );
            }
          }
        }
      }

      const { slot } = after.__snapshot_def;

      const beforeChildNodes = before.children ?? [];
      const afterChildNodes = after.childNodes;

      if (!slot) {
        return;
      }

      // Hoisted out of the loop: none of this depends on the slot entry.
      const diffChildren = (
        filteredBeforeChildNodes: SerializedSnapshotInstance[],
        filteredAfterChildNodes: BackgroundSnapshotInstance[],
        isListHasItemKey: boolean,
      ) => {
        const diffResult = diffArrayLepus(
          filteredBeforeChildNodes,
          filteredAfterChildNodes,
          (a, b) => a.type === b.type,
          (a, b) => {
            helper(a, b);
          },
          isListHasItemKey,
        );
        diffArrayAction(
          filteredBeforeChildNodes,
          diffResult,
          (node, target) => {
            if (shouldProfile) {
              profileStart('ReactLynx::BSI::reconstructInstanceTree', {
                args: {
                  id: String(node.__id),
                  snapshotType: String(node.type),
                  source: getSnapshotVNodeSource(node.__id) ?? '',
                },
              });
            }
            try {
              reconstructInstanceTree([node], before.id, target?.id);
            } finally {
              if (shouldProfile) {
                profileEnd();
              }
            }
            return undefined as unknown as SerializedSnapshotInstance;
          },
          node => {
            if (shouldProfile) {
              profileStart('ReactLynx::hydrate::removeChild', {
                args: {
                  id: String(node.id),
                  snapshotType: String(node.type),
                  source: getSnapshotVNodeSource(node.id) ?? '',
                  parentId: String(before.id),
                },
              });
              try {
                snapshotPatch.push(
                  SnapshotOperation.RemoveChild,
                  before.id,
                  node.id,
                );
              } finally {
                profileEnd();
              }
            } else {
              snapshotPatch.push(
                SnapshotOperation.RemoveChild,
                before.id,
                node.id,
              );
            }
          },
          (node, target) => {
            // changedList.push([SnapshotOperation.RemoveChild, before.id, node.id]);
            if (shouldProfile) {
              profileStart('ReactLynx::hydrate::insertBefore', {
                args: {
                  id: String(node.id),
                  snapshotType: String(node.type),
                  source: getSnapshotVNodeSource(node.id) ?? '',
                  parentId: String(before.id),
                  targetId: String(target?.id ?? ''),
                },
              });
              try {
                snapshotPatch.push(
                  SnapshotOperation.InsertBefore,
                  before.id,
                  node.id,
                  target?.id,
                  node.slotIndex ?? 0,
                );
              } finally {
                profileEnd();
              }
            } else {
              snapshotPatch.push(
                SnapshotOperation.InsertBefore,
                before.id,
                node.id,
                target?.id,
                node.slotIndex ?? 0,
              );
            }
          },
        );
      };

      slot.forEach(([type], index) => {
        switch (type) {
          case DynamicPartType.Slot:
          case DynamicPartType.MultiChildren: {
            // TODO: the following null assertions are not 100% safe
            const v1 = beforeChildNodes[index]!;
            const v2 = afterChildNodes[index]!;
            helper(v1, v2);
            break;
          }
          case DynamicPartType.SlotV2:
          case DynamicPartType.Children: {
            let filteredBeforeChildNodes = beforeChildNodes;
            let filteredAfterChildNodes = afterChildNodes;
            if (type === DynamicPartType.SlotV2) {
              filteredBeforeChildNodes = beforeChildNodes.filter(v => (v.slotIndex ?? 0) === index);
              filteredAfterChildNodes = afterChildNodes.filter(v => v.__slotIndex === index);
            }

            // Children match pairwise by type, so the diff is empty — do what
            // `diffArrayLepus` + `diffArrayAction` would do without allocating
            // the diff structures.
            const length = filteredBeforeChildNodes.length;
            if (length === filteredAfterChildNodes.length) {
              let samePairwise = true;
              for (let i = 0; i < length; i++) {
                if (filteredBeforeChildNodes[i]!.type !== filteredAfterChildNodes[i]!.type) {
                  samePairwise = false;
                  break;
                }
              }
              if (samePairwise) {
                for (let i = 0; i < length; i++) {
                  helper(filteredBeforeChildNodes[i]!, filteredAfterChildNodes[i]!);
                }
                break;
              }
            }

            diffChildren(filteredBeforeChildNodes, filteredAfterChildNodes, false);
            break;
          }
          case DynamicPartType.ListSlotV2:
          case DynamicPartType.ListChildren: {
            let filteredBeforeChildNodes = beforeChildNodes;
            let filteredAfterChildNodes = afterChildNodes;
            if (type === DynamicPartType.ListSlotV2) {
              filteredBeforeChildNodes = beforeChildNodes.filter(v => (v.slotIndex ?? 0) === index);
              filteredAfterChildNodes = afterChildNodes.filter(v => v.__slotIndex === index);
            }

            diffChildren(filteredBeforeChildNodes, filteredAfterChildNodes, true);
            break;
          }
          default:
            throw new Error('Unexpected slot type: ' + type);
        }
      });
    };

    helper(before, after);
    // Hydration should not trigger ref updates. They were incorrectly triggered when using `setAttribute` to add values to the patch list.
    clearQueuedRefs(root);
    clearPendingPortalInsertBefore(root);
    root.patch = [];
    return snapshotPatch;
  } finally {
    if (shouldProfile) {
      profileEnd();
    }
  }
}
