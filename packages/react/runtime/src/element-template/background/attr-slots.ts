// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { PageTiming } from '../../core/performance.js';
import { getSpreadRefFromValue, queueRefAttrUpdate } from '../prop-adapters/ref.js';
import { isSpreadRecord } from '../prop-adapters/spread.js';
import { ElementTemplateUpdateOps } from '../protocol/opcodes.js';
import type { ElementTemplateUpdateOp } from '../protocol/opcodes.js';
import type { SerializableValue } from '../protocol/types.js';
import {
  adaptRefAttrSlot,
  adaptSpreadAttrSlot,
  adaptTimingFlagAttrSlot,
  adaptTypedSpreadAttrSlot,
  getEtAttrPlan,
  getMainThreadDynamicAttrSlotKinds,
  resolveEtAttrPlan,
} from '../runtime/template/attr-slot-plan.js';
import type {
  DecodedEtAttrPlan,
  EtAttrAdapter,
  EtAttrAdapterContext,
  EtAttrPlan,
} from '../runtime/template/attr-slot-plan.js';

export interface PrepareAttributeSlotsOptions {
  previousPreparedSlots?: readonly unknown[];
  previousRawSlots?: readonly unknown[];
  attributePlan?: EtAttrPlan | undefined;
  timing?: PageTiming | undefined;
}

function normalizeAttributeSlots(rawSlots: readonly unknown[]): SerializableValue[] {
  let normalizedSlots: SerializableValue[] | undefined;
  for (let slotIndex = 0; slotIndex < rawSlots.length; slotIndex += 1) {
    const rawSlot = rawSlots[slotIndex];
    if (rawSlot !== undefined) {
      continue;
    }
    normalizedSlots ??= rawSlots.slice() as SerializableValue[];
    normalizedSlots[slotIndex] = null;
  }
  return normalizedSlots ?? rawSlots as SerializableValue[];
}

function queuePlannedRefAttributeSlotUpdates(
  instance: { readonly instanceId: number; readonly type?: string },
  attrPlan: readonly (number | EtAttrAdapter)[],
  previousRawSlots?: readonly unknown[],
  nextRawSlots?: readonly unknown[],
): void {
  for (let planIndex = 0; planIndex < attrPlan.length; planIndex += 2) {
    const attrSlotIndex = attrPlan[planIndex] as number;
    const adapter = attrPlan[planIndex + 1] as EtAttrAdapter;

    if (adapter === adaptRefAttrSlot) {
      queueRefAttrUpdate(
        previousRawSlots?.[attrSlotIndex],
        nextRawSlots?.[attrSlotIndex],
        instance,
        attrSlotIndex,
      );
      continue;
    }

    if (adapter === adaptSpreadAttrSlot || adapter === adaptTypedSpreadAttrSlot) {
      const previousSpreadRef = getSpreadRefFromValue(previousRawSlots?.[attrSlotIndex]);
      const nextSpreadRef = getSpreadRefFromValue(nextRawSlots?.[attrSlotIndex]);
      if (previousSpreadRef === undefined && nextSpreadRef === undefined) {
        continue;
      }
      queueRefAttrUpdate(
        previousSpreadRef,
        nextSpreadRef ?? null,
        instance,
        attrSlotIndex,
      );
    }
  }
}

export function prepareAttributeSlots(
  templateKey: string,
  handleId: number,
  rawSlots: readonly unknown[],
  options?: PrepareAttributeSlotsOptions,
): SerializableValue[] {
  const attrPlan = options?.attributePlan ?? getEtAttrPlan(templateKey);
  if (!attrPlan || attrPlan.length === 0) {
    return normalizeAttributeSlots(rawSlots);
  }

  const normalizedSlots = normalizeAttributeSlots(rawSlots);
  const preparedSlots = normalizedSlots === rawSlots
    ? rawSlots.slice() as SerializableValue[]
    : normalizedSlots;
  const previousPreparedSlots = options?.previousPreparedSlots;
  const previousRawSlots = options?.previousRawSlots;
  const adapterContext: EtAttrAdapterContext | undefined = previousPreparedSlots && previousRawSlots
    ? {
      previousPreparedSlots,
      previousRawSlots,
      timing: options?.timing,
    }
    : undefined;
  for (let planIndex = 0; planIndex < attrPlan.length; planIndex += 2) {
    const attrSlotIndex = attrPlan[planIndex] as number;
    const adapter = attrPlan[planIndex + 1] as EtAttrAdapter;
    const rawValue = rawSlots[attrSlotIndex];
    preparedSlots[attrSlotIndex] = adapter(handleId, attrSlotIndex, rawValue, adapterContext);
  }

  return preparedSlots;
}

export function queueRefAttributeSlotUpdates(
  templateKey: string,
  instance: { readonly instanceId: number; readonly type?: string },
  previousRawSlots?: readonly unknown[],
  nextRawSlots?: readonly unknown[],
  attributePlan?: EtAttrPlan,
): void {
  const attrPlan = attributePlan ?? getEtAttrPlan(templateKey);
  if (!attrPlan || attrPlan.length === 0) {
    return;
  }

  queuePlannedRefAttributeSlotUpdates(instance, attrPlan, previousRawSlots, nextRawSlots);
}

export function getAttributeSlotUpdateOp(
  templateType: string,
  attrSlotIndex: number,
): ElementTemplateUpdateOp {
  const kind = getMainThreadDynamicAttrSlotKinds(templateType)?.get(attrSlotIndex);
  if (kind === 'gesture') {
    return ElementTemplateUpdateOps.setGesture;
  }
  if (kind === 'mt-event') {
    return ElementTemplateUpdateOps.setMainThreadEvent;
  }
  if (kind === 'mt-ref') {
    return ElementTemplateUpdateOps.setMainThreadRef;
  }
  return ElementTemplateUpdateOps.setAttribute;
}

export function hasTimingFlagForCreate(
  templateType: string,
  preparedSlots: readonly SerializableValue[],
  attributePlan?: EtAttrPlan,
): boolean {
  const attrPlan: DecodedEtAttrPlan | undefined = attributePlan ?? resolveEtAttrPlan(templateType);
  if (!attrPlan) {
    return false;
  }
  if (attrPlan.hasStaticTimingFlag) {
    return true;
  }
  if (attrPlan.hasNoTimingFlagSlot) {
    return false;
  }
  for (let planIndex = 0; planIndex < attrPlan.length; planIndex += 2) {
    const attrSlotIndex = attrPlan[planIndex] as number;
    const adapter = attrPlan[planIndex + 1] as EtAttrAdapter;
    const slotValue = preparedSlots[attrSlotIndex];
    if (adapter === adaptTimingFlagAttrSlot) {
      if (slotValue != null) {
        return true;
      }
    } else if (
      (adapter === adaptSpreadAttrSlot || adapter === adaptTypedSpreadAttrSlot) && isSpreadRecord(slotValue)
      && slotValue['__lynx_timing_flag'] != null
    ) {
      return true;
    }
  }
  return false;
}
