// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { beforeEach, expect, it } from 'vitest';

import { registerBuiltinRawTextTemplate, registerTemplates } from '../../debug/registry.js';

beforeEach(() => {
  registerBuiltinRawTextTemplate();
  registerTemplates([{
    templateId: '_et_nested_slot',
    compiledTemplate: {
      kind: 'element',
      type: 'view',
      attributesArray: [{ kind: 'slot', key: 'id', attrSlotIndex: 0 }],
      children: [{
        kind: 'element',
        type: 'text',
        children: [{ kind: 'childSlot', type: 'slot', elementSlotIndex: 0 }],
      }],
    },
  }]);
});

it('preserves children nested under static elements across attribute and child updates', () => {
  const a = __CreateElementTemplate('_et_builtin_raw_text', null, ['A'], [], 1);
  const b = __CreateElementTemplate('_et_builtin_raw_text', null, ['B'], [], 2);
  const root = __CreateElementTemplate('_et_nested_slot', null, ['before'], [[a]], 3);
  const slots = () => __SerializeElementTemplate(root).childSlots;
  expect(slots()).toMatchObject([[{ uid: 1 }]]);

  __SetAttributeOfElementTemplate(root, 0, 'after');
  expect(slots()).toMatchObject([[{ uid: 1 }]]);
  __InsertNodeToElementTemplate(root, 0, b, a);
  expect(slots()).toMatchObject([[{ uid: 2 }, { uid: 1 }]]);
  __RemoveNodeFromElementTemplate(root, 0, b);
  expect(slots()).toMatchObject([[{ uid: 1 }]]);
});

it('preserves sparse logical children even when their slot has no mount point', () => {
  const child = __CreateElementTemplate('_et_builtin_raw_text', null, ['A'], [], 1);
  const input: ElementTemplateHandle[][] = [];
  input[1] = [child];
  const root = __CreateElementTemplate('_et_nested_slot', null, [], input, 2);
  input[1].length = 0;
  const slots = __SerializeElementTemplate(root).childSlots;
  expect(slots).toHaveLength(2);
  expect(slots?.[0] == null).toBe(true);
  expect(slots?.[1]).toMatchObject([{ uid: 1 }]);

  __InsertNodeToElementTemplate(root, 0, child);
  expect(__SerializeElementTemplate(root).childSlots).toMatchObject([[{ uid: 1 }], []]);
});

it('distinguishes identical-looking template handles in nested PAPI arguments', () => {
  const a = __CreateElementTemplate('_et_builtin_raw_text', null, ['A'], [], 1);
  const b = __CreateElementTemplate('_et_builtin_raw_text', null, ['A'], [], 2);
  expect([[a]]).not.toEqual([[b]]);
  expect([[a]]).toEqual([[a]]);
});

it('resolves a compiled template in its own bundle when IDs overlap', () => {
  const register = (entry: string, index: number) => {
    registerTemplates([{
      templateId: '_et_shared',
      compiledTemplate: {
        kind: 'element',
        type: 'view',
        attributesArray: [{ kind: 'slot', key: 'id', attrSlotIndex: index }],
      },
    }], entry);
  };
  register('__Card__', 2);
  register('first', 0);
  register('second', 1);
  const main = __CreateElementTemplate('_et_shared', null, ['a', 'b', 'c'], [], 2);
  expect(__GetElementByAttrSlot(main, 2)).not.toBeNull();
  const first = __CreateElementTemplate('_et_shared', 'first', ['a', 'b'], [], 1);
  expect(__GetElementByAttrSlot(first, 0)).not.toBeNull();
  expect(__GetElementByAttrSlot(first, 1)).toBeNull();
});
