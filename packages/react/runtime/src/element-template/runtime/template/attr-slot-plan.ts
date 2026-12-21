// Copyright 2025 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { prepareMTEventCtxForNative } from './main-thread-event-ctx.js';
import { prepareMTRefForNative } from './main-thread-ref-ctx.js';
import { isMainThreadFunction } from '../../../core/main-thread-function.js';
import type { PageTiming } from '../../../core/performance.js';
import { getEventValue } from '../../prop-adapters/event-value.js';
import { prepareGestureForNative } from '../../prop-adapters/gesture.js';
import type { GestureSlotValue } from '../../prop-adapters/gesture.js';
import { prepareRefAttrSlot } from '../../prop-adapters/ref.js';
import { prepareSpreadAttrSlot, prepareTypedSpreadAttrSlot } from '../../prop-adapters/spread.js';
import { MAIN_BUNDLE_URL_SENTINEL } from '../../protocol/template-type.js';
import type { SerializableValue } from '../../protocol/types.js';

export interface EtAttrAdapterContext {
  previousPreparedSlots: readonly unknown[];
  previousRawSlots: readonly unknown[];
  timing?: PageTiming | undefined;
}

export type EtAttrAdapter = (
  handleId: number,
  attrSlotIndex: number,
  value: unknown,
  context?: EtAttrAdapterContext,
) => SerializableValue | null;

export type EtAttrPlan = (number | EtAttrAdapter)[];

export type EtBundleAttrPlans = Record<
  string,
  string | EtAttrPlan | undefined
>;

const plansByBundle = Object.create(null) as Record<string, EtBundleAttrPlans | undefined>;
let hasRegisteredAttrPlans = false;

export type DecodedEtAttrPlan = EtAttrPlan & {
  hasStaticTimingFlag?: boolean;
  hasNoTimingFlagSlot?: boolean;
};

export type MainThreadDynamicAttrKind = 'mt-event' | 'mt-ref' | 'gesture' | 'spread';

const TYPED_LIST_TEMPLATE_TYPE = 'list';
const TYPED_ELEMENT_ATTRIBUTES_SLOT_INDEX = 0;
const TYPED_LIST_DYNAMIC_SLOT_KINDS: ReadonlyMap<number, MainThreadDynamicAttrKind> = new Map([
  [TYPED_ELEMENT_ATTRIBUTES_SLOT_INDEX, 'spread'],
]);

const mainThreadDynamicAttrSlotKinds = new Map<
  string,
  ReadonlyMap<number, MainThreadDynamicAttrKind> | null
>();

export function getMainThreadDynamicAttrSlotKinds(
  templateType: string,
): ReadonlyMap<number, MainThreadDynamicAttrKind> | undefined {
  if (templateType === TYPED_LIST_TEMPLATE_TYPE) {
    return TYPED_LIST_DYNAMIC_SLOT_KINDS;
  }
  const cached = mainThreadDynamicAttrSlotKinds.get(templateType);
  if (cached !== undefined) {
    return cached ?? undefined;
  }

  const attrPlan = getEtAttrPlan(templateType);
  let slotKinds: Map<number, MainThreadDynamicAttrKind> | undefined;
  if (attrPlan) {
    for (let planIndex = 0; planIndex < attrPlan.length; planIndex += 2) {
      const adapter = attrPlan[planIndex + 1];
      let kind: MainThreadDynamicAttrKind | undefined;
      if (adapter === adaptMTEventAttrSlot) {
        kind = 'mt-event';
      } else if (adapter === adaptGestureAttrSlot) {
        kind = 'gesture';
      } else if (adapter === adaptMTRefAttrSlot) {
        kind = 'mt-ref';
      } else if (adapter === adaptSpreadAttrSlot) {
        kind = 'spread';
      }
      if (kind) {
        (slotKinds ??= new Map()).set(attrPlan[planIndex] as number, kind);
      }
    }
  }
  mainThreadDynamicAttrSlotKinds.set(templateType, slotKinds ?? null);
  return slotKinds;
}

export function hasMainThreadRefAttrSlot(templateType: string): boolean {
  const slotKinds = getMainThreadDynamicAttrSlotKinds(templateType);
  if (!slotKinds) {
    return false;
  }
  for (const kind of slotKinds.values()) {
    if (kind === 'mt-ref' || kind === 'spread') {
      return true;
    }
  }
  return false;
}

export function adaptEventAttrSlot(
  handleId: number,
  attrSlotIndex: number,
  value: unknown,
): SerializableValue | null {
  if (value === null || value === undefined || value === false) {
    return null;
  }
  return getEventValue(handleId, attrSlotIndex);
}

export function adaptMTEventAttrSlot(
  handleId: number,
  attrSlotIndex: number,
  value: unknown,
  context?: EtAttrAdapterContext,
): SerializableValue | null {
  if (value === null || value === undefined || value === false) {
    return null;
  }
  if (!isMainThreadFunction(value)) {
    if (__DEV__) {
      lynx.reportError(
        new Error(`ElementTemplate main-thread event slot ${handleId}:${attrSlotIndex} expects a worklet ctx object.`),
      );
    }
    return null;
  }
  return prepareMTEventCtxForNative(
    value,
    context?.previousPreparedSlots?.[attrSlotIndex],
    context?.previousRawSlots?.[attrSlotIndex],
  );
}

export function adaptRefAttrSlot(
  handleId: number,
  attrSlotIndex: number,
  value: unknown,
): SerializableValue | null {
  return prepareRefAttrSlot(handleId, attrSlotIndex, value);
}

export function adaptMTRefAttrSlot(
  _handleId: number,
  attrSlotIndex: number,
  value: unknown,
  context?: EtAttrAdapterContext,
): SerializableValue | null {
  return prepareMTRefForNative(
    value,
    context?.previousPreparedSlots?.[attrSlotIndex],
    context?.previousRawSlots?.[attrSlotIndex],
  );
}

export function adaptGestureAttrSlot(
  _handleId: number,
  attrSlotIndex: number,
  value: unknown,
  context?: EtAttrAdapterContext,
): SerializableValue | null {
  return prepareGestureForNative(
    value,
    context?.previousPreparedSlots[attrSlotIndex] as GestureSlotValue | null | undefined,
  ) as unknown as SerializableValue | null;
}

export function adaptSpreadAttrSlot(
  handleId: number,
  attrSlotIndex: number,
  value: unknown,
  context?: EtAttrAdapterContext,
): SerializableValue | null {
  return prepareSpreadAttrSlot(handleId, attrSlotIndex, value, context);
}

export function adaptTypedSpreadAttrSlot(
  handleId: number,
  attrSlotIndex: number,
  value: unknown,
  context?: EtAttrAdapterContext,
): SerializableValue | null {
  return prepareTypedSpreadAttrSlot(handleId, attrSlotIndex, value, context);
}

export function adaptTimingFlagAttrSlot(
  _handleId: number,
  attrSlotIndex: number,
  value: unknown,
  context?: EtAttrAdapterContext,
): SerializableValue | null {
  if (__BACKGROUND__ && context?.timing?.pipeline) {
    const previousValue = context.previousRawSlots[attrSlotIndex];
    if (previousValue != value) {
      context.timing.enableTimestamps();
    }
  }
  return (value ?? null) as SerializableValue | null;
}

const ET_ATTR_ADAPTER_BY_CODE: Record<string, EtAttrAdapter | undefined> = Object.assign(
  Object.create(null) as Record<string, EtAttrAdapter | undefined>,
  {
    e: adaptEventAttrSlot,
    m: adaptMTEventAttrSlot,
    r: adaptRefAttrSlot,
    f: adaptMTRefAttrSlot,
    g: adaptGestureAttrSlot,
    s: adaptSpreadAttrSlot,
    t: adaptTimingFlagAttrSlot,
  },
);

function decodeAttrPlan(encoded: string): DecodedEtAttrPlan {
  const plan: DecodedEtAttrPlan = [];
  const end = encoded.length;
  let cursor = 0;
  let hasTimingFlagSlot = false;
  while (cursor < end) {
    const codeChar = encoded.charAt(cursor);
    cursor += 1;
    if (codeChar === 'T') {
      Object.defineProperty(plan, 'hasStaticTimingFlag', { value: true });
      break;
    }
    const adapter = ET_ATTR_ADAPTER_BY_CODE[codeChar]!;
    if (codeChar === 't' || codeChar === 's') {
      hasTimingFlagSlot = true;
    }
    let slotIndex = 0;
    while (cursor < end) {
      const code = encoded.charCodeAt(cursor);
      if (code === 44 /* ',' */) {
        cursor += 1;
        break;
      }
      slotIndex = slotIndex * 10 + (code - 48);
      cursor += 1;
    }
    plan.push(slotIndex, adapter);
  }
  if (!hasTimingFlagSlot) {
    Object.defineProperty(plan, 'hasNoTimingFlagSlot', { value: true });
  }
  return plan;
}

/**
 * Returns the per-bundle attribute-slot plan table for compiled modules to
 * register compact encoded plans under bare template keys. Individual entries
 * are decoded and replaced in place on first lookup by `getEtAttrPlan`.
 */
export function __etAttrPlanBundle(bundleUrl: string): EtBundleAttrPlans {
  let plans = plansByBundle[bundleUrl];
  if (plans === undefined) {
    plans = Object.create(null) as EtBundleAttrPlans;
    plansByBundle[bundleUrl] = plans;
    hasRegisteredAttrPlans = true;
  }
  return plans;
}

export function resolveEtAttrPlan(templateType: string): DecodedEtAttrPlan | undefined {
  if (!hasRegisteredAttrPlans) {
    return undefined;
  }
  const delimiter = templateType.lastIndexOf(':');
  const bundleUrl = delimiter < 0 ? MAIN_BUNDLE_URL_SENTINEL : templateType.slice(0, delimiter);
  const plans = plansByBundle[bundleUrl];
  if (plans === undefined) {
    return undefined;
  }
  const templateKey = delimiter < 0 ? templateType : templateType.slice(delimiter + 1);
  const entry = plans[templateKey];
  if (entry === undefined) {
    return undefined;
  }
  if (typeof entry === 'string') {
    const plan = decodeAttrPlan(entry);
    plans[templateKey] = plan;
    return plan;
  }
  return entry as DecodedEtAttrPlan;
}

export function getEtAttrPlan(templateType: string): EtAttrPlan | undefined {
  const plan = resolveEtAttrPlan(templateType);
  return plan && plan.length > 0 ? plan : undefined;
}

export function clearEtAttrPlanMap(): void {
  for (const bundleUrl in plansByBundle) {
    delete plansByBundle[bundleUrl];
  }
  hasRegisteredAttrPlans = false;
  mainThreadDynamicAttrSlotKinds.clear();
}
