// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { Attributes, Element, ElementPAPI } from './types.js';

export type Descriptor =
  | { kind: 'static'; key: string; value: unknown }
  | { kind: 'slot'; key: string; attrSlotIndex: number }
  | { kind: 'spread'; attrSlotIndex: number };

export function resolveAttributes(
  descriptors: Descriptor[],
  slots: unknown[],
): Attributes {
  const values = Object.create(null) as Attributes;
  // Re-evaluate just this element in source order. Removing a spread key
  // can expose an earlier static attribute or another slot.
  for (const attr of descriptors) {
    switch (attr.kind) {
      case 'static':
        values[attr.key] = attr.value;
        break;
      case 'slot':
        values[attr.key] = slots[attr.attrSlotIndex];
        break;
      case 'spread':
        Object.assign(values, slots[attr.attrSlotIndex]);
        break;
      default:
        throw new Error('Unsupported Element Template attribute descriptor');
    }
  }
  return values;
}

interface Gesture {
  id: number;
  type: number;
  callbacks: unknown[];
  config: Attributes;
  relationMap: Attributes;
}

function gestures(input: unknown): Gesture[] {
  if (input == null) return [];
  const gesture = input as { type: string; value: Gesture[] };
  if (gesture.type !== 'gesture') throw new Error('Unsupported gesture value');
  return gesture.value;
}

const eventPattern =
  /^(?:main-thread:)?(bind|catch|capture-bind|capture-catch|global-bind)([A-Za-z]+)$/;

export function applyAttributes(
  api: ElementPAPI,
  element: Element,
  previous: Attributes,
  next: Attributes,
  bundle?: string,
): void {
  let datasetChanged = false;
  for (const key of new Set([...Object.keys(previous), ...Object.keys(next)])) {
    const value = next[key];
    if (previous[key] === value) continue;
    switch (key) {
      case 'id':
        api.__SetID(element, value ?? '');
        break;
      case 'class':
      case 'className':
        api.__SetClasses(element, value ?? '');
        break;
      case 'style':
        api.__SetInlineStyles(element, value ?? '');
        break;
      case 'css-id':
        api.__SetCSSId([element], Number(value ?? 0), bundle);
        break;
      case 'main-thread:ref':
        // ReactLynx resolves this slot through __GetElementByAttrSlot.
        break;
      case 'main-thread:gesture': {
        for (const old of gestures(previous[key])) {
          api.__RemoveGestureDetector(element, old.id);
        }
        const detectors = gestures(value);
        api.__SetAttribute(element, 'has-react-gesture', detectors.length > 0);
        api.__SetAttribute(
          element,
          'flatten',
          detectors.length > 0 ? false : next['flatten'] ?? null,
        );
        for (const { id, type, config, callbacks, relationMap } of detectors) {
          api.__SetGestureDetector(
            element,
            id,
            type,
            { config, callbacks },
            relationMap,
          );
        }
        break;
      }
      default: {
        if (key.startsWith('data-')) {
          datasetChanged = true;
          break;
        }
        const match = eventPattern.exec(key);
        if (match) {
          const prefix = match[1]!;
          const type = prefix.startsWith('capture-')
            ? prefix
            : prefix + 'Event';
          api.__AddEvent(element, type, match[2]!, value ?? undefined);
        } else {
          api.__SetAttribute(element, key, value ?? null);
        }
      }
    }
  }
  if (datasetChanged) {
    const dataset = Object.create(null) as Attributes;
    for (const key of Object.keys(next)) {
      if (key.startsWith('data-') && next[key] != null) {
        dataset[key.slice(5)] = next[key];
      }
    }
    api.__SetDataset(element, dataset);
  }
}
