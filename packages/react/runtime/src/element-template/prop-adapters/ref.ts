// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { OrdinaryRefEffectQueue, SelectorRefProxy, normalizeRefValue } from '../../core/ref.js';
import type { OrdinaryRef, RefProxyForwardedMethods } from '../../core/ref.js';
import { hydrationMap } from '../hydration-map.js';
import type { SerializableValue } from '../protocol/types.js';

export type EtRef = OrdinaryRef<ElementTemplateRefProxy>;

type RefToken = [
  handleId: number,
  attrSlotIndex: number,
  templateType: string | undefined,
];

export class ElementTemplateRefState {
  readonly effects: OrdinaryRefEffectQueue<ElementTemplateRefProxy, RefToken> = new OrdinaryRefEffectQueue();
  readonly delayedUiOps: (() => void)[] = [];
  ready = false;

  constructor(readonly handles: Map<number, number> = new Map()) {}
}

export const pageRefState: ElementTemplateRefState = /* @__PURE__ */ new ElementTemplateRefState(hydrationMap);

export interface RefOwner {
  readonly instanceId: number;
  readonly type?: string;
  readonly ownerDocument: { refs: ElementTemplateRefState };
}

export function getRefValue(handleId: number, attrSlotIndex: number): string {
  return `${handleId}-${attrSlotIndex}`;
}

export function flushDelayedRefUiOps(state: ElementTemplateRefState = pageRefState): void {
  const tasks = state.delayedUiOps.splice(0);
  state.ready = true;

  for (const task of tasks) {
    task();
  }
}

export function clearDelayedRefUiOps(): void {
  pageRefState.delayedUiOps.length = 0;
}

export class ElementTemplateRefProxy extends SelectorRefProxy<ElementTemplateRefProxy> {
  constructor(
    private readonly handleId: number,
    private readonly attrSlotIndex: number,
    templateType?: string,
    private readonly state: ElementTemplateRefState = pageRefState,
  ) {
    super();
    return this.createProxy(templateType);
  }

  protected createProxyTarget(): ElementTemplateRefProxy {
    return new ElementTemplateRefProxy(this.handleId, this.attrSlotIndex, undefined, this.state);
  }

  protected runOrDelay(task: () => void): void {
    if (this.state.ready) task();
    else this.state.delayedUiOps.push(task);
  }

  get selector(): string {
    return `[ref=${getRefValue(this.state.handles.get(this.handleId) ?? this.handleId, this.attrSlotIndex)}]`;
  }
}

export interface ElementTemplateRefProxy extends RefProxyForwardedMethods<ElementTemplateRefProxy> {}

export function getRefFromValue(value: unknown): EtRef | null {
  return normalizeRefValue<ElementTemplateRefProxy>(value) ?? null;
}

function hasOwnRef(value: unknown): value is { ref?: unknown } {
  return value !== null
    && typeof value === 'object'
    && !Array.isArray(value)
    && Object.prototype.hasOwnProperty.call(value, 'ref');
}

export function getSpreadRefFromValue(value: unknown): EtRef | null | undefined {
  if (!hasOwnRef(value)) {
    return undefined;
  }
  return getRefFromValue(value.ref);
}

export function prepareRefAttrSlot(
  handleId: number,
  attrSlotIndex: number,
  value: unknown,
): SerializableValue | null {
  if (__LEPUS__ && value === 1) {
    // The LEPUS transform cannot carry the background ref callback/object into
    // first-screen create, so direct refs arrive here as an internal presence
    // marker. Background JS still validates the real user ref before attaching.
    return getRefValue(handleId, attrSlotIndex);
  }
  if (getRefFromValue(value) === null) {
    return null;
  }
  return getRefValue(handleId, attrSlotIndex);
}

export function prepareSpreadRefAttrValue(
  handleId: number,
  attrSlotIndex: number,
  value: unknown,
): SerializableValue | null | undefined {
  const ref = getSpreadRefFromValue(value);
  if (ref === undefined) {
    return undefined;
  }
  return ref === null ? null : getRefValue(handleId, attrSlotIndex);
}

export function queueRefAttrUpdate(
  oldValue: unknown,
  newValue: unknown,
  instance: RefOwner,
  attrSlotIndex: number,
): void {
  const oldRef = getRefFromValue(oldValue);
  const newRef = getRefFromValue(newValue);
  instance.ownerDocument.refs.effects.queue(oldRef, newRef, instance, attrSlotIndex, [
    instance.instanceId,
    attrSlotIndex,
    instance.type,
  ]);
}

export function flushPendingRefs(state: ElementTemplateRefState = pageRefState): void {
  state.effects.flush(([handleId, attrSlotIndex, templateType]) =>
    new ElementTemplateRefProxy(handleId, attrSlotIndex, templateType, state)
  );
}

export function clearPendingRefs(): void {
  pageRefState.effects.clear();
}

export function hasPendingRefs(state: ElementTemplateRefState = pageRefState): boolean {
  return state.effects.hasPending();
}

export function clearRefState(): void {
  clearPendingRefs();
  hydrationMap.clear();
  clearDelayedRefUiOps();
  pageRefState.ready = false;
}
