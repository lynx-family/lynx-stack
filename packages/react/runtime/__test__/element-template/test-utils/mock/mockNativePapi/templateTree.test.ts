// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { describe, expect, it } from 'vitest';

import type { RuntimeOptions } from '../../../../../src/element-template/protocol/types.js';
import { registerTemplates } from '../../debug/registry.js';
import { getRenderedElement } from '../mockNativePapi.js';

function registerView(attributesArray: unknown[], templateId = 'view'): void {
  registerTemplates([{
    templateId,
    compiledTemplate: {
      kind: 'element',
      type: 'view',
      attributesArray,
      children: [0, 1].map(elementSlotIndex => ({ kind: 'childSlot', type: 'slot', elementSlotIndex })),
    },
  }]);
}

describe('Element Template polyfill over Element PAPI', () => {
  it('removes data attributes on nullish worklet ref writes', () => {
    registerView([{ kind: 'spread', attrSlotIndex: 0 }]);
    const root = __CreateElementTemplate('view', null, [], [], 1);
    const element = __GetElementByAttrSlot(root, 0)!;
    for (const value of [null, undefined]) {
      __SetAttribute(element, 'data-is-mounted', false);
      expect(getRenderedElement(root).getAttribute('data-is-mounted')).toBe('false');
      __SetAttribute(element, 'data-is-mounted', value);
      expect(getRenderedElement(root).hasAttribute('data-is-mounted')).toBe(false);
    }
  });

  it('expands spread slots in descriptor order', () => {
    registerView([
      { kind: 'static', key: 'id', value: 'static-id' },
      { kind: 'spread', attrSlotIndex: 0 },
      { kind: 'slot', key: 'id', attrSlotIndex: 1 },
    ]);
    const root = __CreateElementTemplate('view', null, [{ id: 'spread-id', class: 'primary' }, 'slot-id'], [], 1);
    expect(getRenderedElement(root)).toMatchObject({ id: 'slot-id', className: 'primary' });
  });

  it('replaces a whole spread slot without replacing its element', () => {
    registerView([{ kind: 'spread', attrSlotIndex: 0 }]);
    const root = __CreateElementTemplate('view', null, [{ id: 'cta', class: 'primary' }], [], 1);
    const element = __GetElementByAttrSlot(root, 0);
    __SetAttributeOfElementTemplate(root, 0, { id: 'cta-next' });
    expect(__GetElementByAttrSlot(root, 0)).toBe(element);
    expect(element).toMatchObject({ id: 'cta-next', className: '' });
    expect(__SerializeElementTemplate(root).attributeSlots).toEqual([{ id: 'cta-next' }]);
  });

  it('serializes logical list items, omitting callbacks from attributes and options', () => {
    const child = __CreateElementTemplate('_et_builtin_raw_text', null, ['row'], [], 2);
    const callback = () => child;
    const list = __CreateTypedElementTemplate(
      'list',
      {
        'component-at-index': callback,
        'update-list-info': { insertAction: [] },
      },
      [[child]],
      1,
      { estimatedHeight: 80, callback } as unknown as RuntimeOptions,
    );
    expect(__SerializeElementTemplate(list)).toEqual({
      tag: 'list',
      attributes: { 'update-list-info': { insertAction: [] } },
      childSlots: [[{ templateKey: '_et_builtin_raw_text', attributeSlots: ['row'], childSlots: [], uid: 2 }]],
      uid: 1,
      options: { estimatedHeight: 80 },
    });
  });

  it('serializes the bundle URL of a compiled node', () => {
    registerView([], 'dynamic-entry:view');
    const root = __CreateElementTemplate('view', 'dynamic-entry', null, null, 1);
    expect(__SerializeElementTemplate(root)).toMatchObject({ templateKey: 'view', bundleUrl: 'dynamic-entry', uid: 1 });
  });

  it('round-trips generic values across updates and isolates the hydration snapshot', () => {
    registerView([{ kind: 'spread', attrSlotIndex: 0 }]);
    const initial = { title: 'first', values: [1, null] };
    const root = __CreateElementTemplate('view', null, [initial], [], 1, { metadata: initial });
    const before = __SerializeElementTemplate(root);
    initial.values[0] = 2;
    __SetAttributeOfElementTemplate(root, 0, { title: 'second' });
    expect(before.attributeSlots).toEqual([{ title: 'first', values: [1, null] }]);
    expect(before.options).toEqual({ metadata: { title: 'first', values: [1, null] } });
    expect(__SerializeElementTemplate(root).attributeSlots).toEqual([{ title: 'second' }]);
    expect(getRenderedElement(root).title).toBe('second');
  });

  it('preserves sparse slot indices and orders children by slot after insertion', () => {
    registerView([]);
    const b = __CreateElementTemplate('_et_builtin_raw_text', null, ['B'], [], 2);
    const root = __CreateElementTemplate('view', null, [], [, [b]], 1);
    expect(__SerializeElementTemplate(root).childSlots).toMatchObject([null, [{ attributeSlots: ['B'] }]]);

    const a = __CreateElementTemplate('_et_builtin_raw_text', null, ['A'], [], 3);
    __InsertNodeToElementTemplate(root, 0, a, null);
    expect(__SerializeElementTemplate(root).childSlots).toMatchObject([
      [{ attributeSlots: ['A'] }],
      [{ attributeSlots: ['B'] }],
    ]);
    expect(getRenderedElement(root).textContent).toBe('AB');
  });

  it('moves a child across compiled slots without duplicating its element', () => {
    registerView([]);
    const child = __CreateElementTemplate('_et_builtin_raw_text', null, ['row'], [], 2);
    const root = __CreateElementTemplate('view', null, [], [[child]], 1);
    __InsertNodeToElementTemplate(root, 1, child, null);
    expect(__SerializeElementTemplate(root).childSlots).toEqual([[], [__SerializeElementTemplate(child)]]);
    expect(getRenderedElement(root).childNodes).toHaveLength(1);
    expect(getRenderedElement(root).firstChild).toBe(getRenderedElement(child));
  });

  it('materializes a stable distinct ElementRef only for slot 0 on typed templates', () => {
    const listHandle = __CreateTypedElementTemplate('list', null, [[]], 9, {});
    const el0 = __GetElementByAttrSlot(listHandle, 0);
    expect(el0).toBe(getRenderedElement(listHandle));
    expect(el0).not.toBe(listHandle);
    expect(__GetElementByAttrSlot(listHandle, 0)).toBe(el0);
    expect(__GetElementByAttrSlot(listHandle, 1)).toBeNull();
  });
});
