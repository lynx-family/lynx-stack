// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { afterEach, expect, it, vi } from 'vitest';

import { initElementTree } from '@lynx-js/testing-environment';
import type { LynxElement } from '@lynx-js/testing-environment';

import { installElementTemplatePolyfill } from '../src/index.js';
import type { TemplateAPI } from '../src/papi/runtime.js';
import type { Element, ElementPAPI } from '../src/papi/types.js';

const templates = {
  card: {
    kind: 'element',
    type: 'view',
    attributesArray: [
      { kind: 'static', key: 'class', value: 'base' },
      { kind: 'slot', key: 'id', attrSlotIndex: 0 },
      { kind: 'spread', attrSlotIndex: 1 },
      { kind: 'slot', key: 'data-count', attrSlotIndex: 2 },
    ],
    children: [{
      kind: 'element',
      type: 'text',
      attributesArray: [
        { kind: 'slot', key: 'main-thread:ref', attrSlotIndex: 3 },
        { kind: 'slot', key: 'bindtap', attrSlotIndex: 4 },
      ],
      children: [
        { kind: 'childSlot', type: 'slot', elementSlotIndex: 0 },
        { kind: 'childSlot', type: 'slot', elementSlotIndex: 1 },
        {
          kind: 'element',
          type: 'raw-text',
          attributesArray: [{ kind: 'static', key: 'text', value: '!' }],
        },
      ],
    }],
  },
  'lazy:card': {
    kind: 'element',
    type: 'image',
    attributesArray: [{ kind: 'slot', key: 'src', attrSlotIndex: 0 }],
  },
  item: { kind: 'element', type: 'list-item' },
};

function setup(input: string | Record<string, unknown> = templates) {
  vi.stubGlobal('lynxTestingEnv', { env: { window } });
  const tree = initElementTree();
  installElementTemplatePolyfill(input, tree);
  const api = tree as unknown as ElementPAPI & TemplateAPI;
  const page = api.__CreateTypedElementTemplate('page', null, null, 0);
  const text = (uid: number, value: string) =>
    api.__CreateElementTemplate('_et_builtin_raw_text', null, [value], [], uid);
  return { api, tree, page, text };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it('renders JSON definitions, diffs spreads and resolves stable nested refs', () => {
  const { api, page, tree } = setup(JSON.stringify(templates));
  api.__SetAttributeOfElementTemplate(page, 0, { id: 'root' });
  const attrs = [
    'a',
    { class: 'override', style: 'color:red', 'data-count': 0, hidden: true },
    3,
    null,
    '-1:4:',
  ];
  const card = api.__CreateElementTemplate('card', null, attrs, null, -1);
  api.__InsertNodeToElementTemplate(page, 0, card);
  const view = api.__GetElementByAttrSlot(card, 0) as LynxElement;
  const nested = api.__GetElementByAttrSlot(card, 3) as LynxElement;
  expect(tree.root?.id).toBe('root');
  expect(tree.root?.firstChild).toBe(view);
  expect(view.firstChild).toBe(nested);
  expect(view.className).toBe('override');
  expect(view.style.color).toBe('red');
  expect(view.dataset['count']).toBe('3');
  expect(nested.eventMap?.['bindEvent:tap']).toBeDefined();
  api.__SetAttributeOfElementTemplate(card, 1, null);
  api.__SetAttributeOfElementTemplate(card, 0, 'b');
  api.__SetAttributeOfElementTemplate(card, 4, null);
  expect(view.className).toBe('base');
  expect(view.id).toBe('b');
  expect(view.hasAttribute('hidden')).toBe(false);
  expect(view.style.color).toBe('');
  expect(nested.eventMap?.['bindEvent:tap']).toBeUndefined();
  expect(api.__GetElementByAttrSlot(card, 3)).toBe(nested);
  expect(api.__GetElementByAttrSlot(card, 9)).toBeNull();
  expect(attrs[0]).toBe('a');
});

it('resolves class aliases in source order and restores the previous class', () => {
  const { api } = setup({
    view: {
      kind: 'element',
      type: 'view',
      attributesArray: [
        { kind: 'static', key: 'class', value: 'base' },
        { kind: 'spread', attrSlotIndex: 0 },
        { kind: 'spread', attrSlotIndex: 1 },
      ],
    },
  });
  const node = api.__CreateElementTemplate(
    'view',
    null,
    [
      { className: 'middle' },
      { class: 'last' },
    ],
    [],
    1,
  );
  const view = api.__GetElementByAttrSlot(node, 0) as LynxElement;
  expect(view.className).toBe('last');
  api.__SetAttributeOfElementTemplate(node, 1, {});
  expect(view.className).toBe('middle');
  api.__SetAttributeOfElementTemplate(node, 0, {});
  expect(view.className).toBe('base');
});

it('replaces object styles and datasets when a spread loses keys', () => {
  const { api } = setup();
  const view = api.__CreateTypedElementTemplate(
    'view',
    {
      style: { color: 'red' },
      'data-extra': 'old',
      'data-count': 1,
    },
    null,
    1,
  );
  const root = api.__GetElementByAttrSlot(view, 0) as LynxElement;
  expect(root.style.color).toBe('red');
  expect(root.dataset['extra']).toBe('old');
  api.__SetAttributeOfElementTemplate(view, 0, {
    style: { width: '1px' },
    'data-count': 2,
  });
  expect(root.style.color).toBe('');
  expect(root.style.width).toBe('1px');
  expect(root.dataset['extra']).toBeUndefined();
  expect(root.dataset['count']).toBe('2');
});

it('serializes nested slots by input index and preserves the raw text UID on update', () => {
  const { api, text } = setup();
  const raw = text(-1, '1');
  const card = api.__CreateElementTemplate('card', null, [], [[raw]], -2);
  const before = api.__SerializeElementTemplate(card);
  api.__SetAttributeOfElementTemplate(raw, 0, '2');
  expect(before).toMatchObject({
    childSlots: [[{ uid: -1, attributeSlots: ['1'] }]],
  });
  expect(api.__SerializeElementTemplate(card)).toMatchObject({
    childSlots: [[{ uid: -1, attributeSlots: ['2'] }]],
  });
});

it('keeps empty groups for declared slots and preserves explicit sparse inputs', () => {
  const { api, text } = setup();
  const empty = api.__CreateElementTemplate('card', null, [], null, -1);
  expect(api.__SerializeElementTemplate(empty)).toMatchObject({
    childSlots: [[], []],
  });
  const raw = text(-2, 'A');
  const card = api.__CreateElementTemplate('card', null, [], [null, [raw]], -3);
  expect(api.__SerializeElementTemplate(card)).toMatchObject({
    childSlots: [null, [{ uid: -2 }]],
  });
  api.__RemoveNodeFromElementTemplate(card, 1, raw);
  expect(api.__SerializeElementTemplate(card)).toMatchObject({
    childSlots: [null, []],
  });
});

it('keeps logical children without a mount point and mounts them only in declared slots', () => {
  const { api, page, text, tree } = setup();
  const a = text(-1, 'A');
  const b = text(-2, 'B');
  const children: Element[][] = [];
  children[2] = [a];
  const card = api.__CreateElementTemplate('card', null, [], children, -3);
  api.__InsertNodeToElementTemplate(page, 0, card);
  const slots = () => api.__SerializeElementTemplate(card)['childSlots'];
  expect(slots()).toMatchObject([null, null, [{ uid: -1 }]]);
  expect(tree.root?.textContent).toBe('!');

  api.__InsertNodeToElementTemplate(card, 0, a);
  api.__InsertNodeToElementTemplate(card, 1, b);
  expect(tree.root?.textContent).toBe('AB!');
  api.__InsertNodeToElementTemplate(card, 2, a);
  api.__InsertNodeToElementTemplate(card, 2, b, a);
  expect(tree.root?.textContent).toBe('!');
  expect(slots()).toMatchObject([[], [], [{ uid: -2 }, { uid: -1 }]]);

  api.__RemoveNodeFromElementTemplate(card, 2, b);
  api.__InsertNodeToElementTemplate(page, 0, a);
  expect(slots()).toEqual([[], [], []]);
  expect(tree.root?.textContent).toBe('!A');
});

it('moves, inserts and removes across adjacent slots without wrapper elements', () => {
  const { api, tree, page, text } = setup();
  const a = text(-2, 'A');
  const b = text(-3, 'B');
  const c = text(1, 'C');
  const card = api.__CreateElementTemplate('card', null, [], [[a], [b]], -1);
  api.__InsertNodeToElementTemplate(page, 0, card);
  const nested = tree.root!.firstChild.firstChild;
  expect(nested.textContent).toBe('AB!');
  expect(nested.childNodes).toHaveLength(3);
  api.__InsertNodeToElementTemplate(card, 1, a, null);
  expect(nested.textContent).toBe('BA!');
  api.__InsertNodeToElementTemplate(card, 0, c);
  expect(nested.textContent).toBe('CBA!');
  api.__InsertNodeToElementTemplate(card, 1, a, b);
  api.__SetAttributeOfElementTemplate(b, 0, 'D');
  const serialized = api.__SerializeElementTemplate(page);
  expect(nested.textContent).toBe('CAD!');
  expect(serialized).toMatchObject({
    tag: 'page',
    uid: 0,
    childSlots: [[{
      templateKey: 'card',
      uid: -1,
      childSlots: [[{ uid: 1 }], [{ uid: -2 }, {
        uid: -3,
        attributeSlots: ['D'],
      }]],
    }]],
  });
  api.__RemoveNodeFromElementTemplate(card, 1, a);
  api.__InsertNodeToElementTemplate(page, 0, b, card);
  expect(tree.root?.textContent).toBe('DC!');
  expect(api.__SerializeElementTemplate(card)).toMatchObject({
    childSlots: [[{ uid: 1 }], []],
  });
  api.__RemoveNodeFromElementTemplate(page, 0, card);
  expect(tree.root?.textContent).toBe('D');
});

it('selects lazy bundle definitions and preserves CSS scope and identity', () => {
  const { api } = setup();
  const setCSSId = vi.spyOn(api, '__SetCSSId');
  const image = api.__CreateElementTemplate(
    'card',
    'lazy',
    ['source'],
    null,
    -1,
  );
  const element = api.__GetElementByAttrSlot(image, 0) as LynxElement;
  expect(element.tagName).toBe('IMAGE');
  expect(setCSSId).toHaveBeenCalledWith([element], 0, 'lazy');
  expect(element.cssId).toBe('lazy:0');
  expect(api.__SerializeElementTemplate(image)).toMatchObject({
    templateKey: 'card',
    bundleUrl: 'lazy',
  });
});

it('uses the lazy bundle scope even if its CSS slot starts unset', () => {
  const { api } = setup({
    'lazy:item': {
      kind: 'element',
      type: 'view',
      attributesArray: [{ kind: 'slot', key: 'css-id', attrSlotIndex: 0 }],
    },
  });
  const item = api.__CreateElementTemplate('item', 'lazy', [], null, 1);
  const root = api.__GetElementByAttrSlot(item, 0) as LynxElement;
  expect(root.cssId).toBe('lazy:0');
  api.__SetAttributeOfElementTemplate(item, 0, 5);
  expect(root.cssId).toBe('lazy:5');
  api.__SetAttributeOfElementTemplate(item, 0, undefined);
  expect(root.cssId).toBe('lazy:0');
});

it('passes element arrays for explicit CSS scopes on creation and update', () => {
  const { api } = setup();
  const setCSSId = vi.spyOn(api, '__SetCSSId');
  const card = api.__CreateElementTemplate(
    'card',
    null,
    [null, { 'css-id': 3 }],
    [],
    1,
  );
  const element = api.__GetElementByAttrSlot(card, 1)!;
  expect(setCSSId).toHaveBeenCalledWith([element], 3, undefined);
  api.__SetAttributeOfElementTemplate(card, 1, { 'css-id': 5 });
  expect(setCSSId).toHaveBeenLastCalledWith([element], 5, undefined);
});

it('rejects mixing in both directions, including via a resolved ref', () => {
  const { api, page, tree } = setup();
  const card = api.__CreateElementTemplate('card', null, null, null, 1);
  const view = api.__GetElementByAttrSlot(card, 0)!;
  const ordinary = tree.__CreateView(0);
  expect(() => api.__CreateElementTemplate('card', null, [], [[ordinary]], 2))
    .toThrow(/handle/);
  expect(() => api.__CreateTypedElementTemplate('list', {}, [[ordinary]], 2))
    .toThrow(/handle/);
  expect(() => api.__InsertNodeToElementTemplate(page, 0, ordinary)).toThrow(
    /handle/,
  );
  expect(() => api.__InsertNodeToElementTemplate(ordinary, 0, card)).toThrow(
    /handle/,
  );
  expect(() => api.__InsertNodeToElementTemplate(page, 0, card, ordinary))
    .toThrow(/handle/);
  expect(() => api.__AppendElement(ordinary, card)).toThrow(/mix/);
  expect(() => api.__AppendElement(view, ordinary)).toThrow(/mix/);
  expect(() => api.__InsertElementBefore(ordinary, view)).toThrow(/mix/);
  expect(() => api.__ReplaceElement(card, ordinary)).toThrow(/mix/);
  const child = tree.__CreateText(0);
  api.__AppendElement(ordinary, child);
  expect(ordinary.firstChild).toBe(child);
});

it('guards batch replacements and swaps before the host mutates any node', () => {
  vi.stubGlobal('lynxTestingEnv', { env: { window } });
  const replace = vi.fn<NonNullable<ElementPAPI['__ReplaceElements']>>();
  const swap = vi.fn<NonNullable<ElementPAPI['__SwapElement']>>();
  const tree = Object.assign(initElementTree(), {
    __ReplaceElements: replace,
    __SwapElement: swap,
  });
  installElementTemplatePolyfill(templates, tree);
  const api = tree as unknown as TemplateAPI;
  const card = api.__CreateElementTemplate('card', null, [], [], 1);
  const ref = api.__GetElementByAttrSlot(card, 3)!;
  const parent = tree.__CreateView(0);
  const child = tree.__CreateView(0);
  expect(() => tree.__ReplaceElements(parent, [child, ref], [])).toThrow(/mix/);
  expect(() => tree.__ReplaceElements(parent, child, [card])).toThrow(/mix/);
  expect(() => tree.__ReplaceElements(ref, [child])).toThrow(/mix/);
  expect(() => tree.__SwapElement(child, ref)).toThrow(/mix/);
  expect(replace).not.toHaveBeenCalled();
  expect(swap).not.toHaveBeenCalled();
  tree.__ReplaceElements(parent, [child], []);
  expect(replace).toHaveBeenCalledWith(parent, [child], []);
});

it('creates typed elements with their own tag and a single root slot', () => {
  const { api, text, page, tree } = setup();
  const a = text(1, 'A');
  const view = api.__CreateTypedElementTemplate(
    'view',
    { id: 'first' },
    [[a]],
    2,
  );
  api.__InsertNodeToElementTemplate(page, 0, view);
  const root = api.__GetElementByAttrSlot(view, 0) as LynxElement;
  expect(tree.root?.firstChild).toBe(root);
  expect(root.localName).toBe('view');
  expect(root.textContent).toBe('A');
  api.__SetAttributeOfElementTemplate(view, 0, { id: 'second' });
  expect(root.id).toBe('second');
  expect(() => api.__InsertNodeToElementTemplate(view, 1, a)).toThrow(/slot/);
  expect(api.__SerializeElementTemplate(view)).toMatchObject({
    tag: 'view',
    attributes: { id: 'second' },
    childSlots: [[{ uid: 1 }]],
  });
});

it('applies and clears initial platform attributes on typed items', () => {
  const { api } = setup();
  const item = api.__CreateTypedElementTemplate('list-item', null, null, 1, {
    __listItemPlatformInfo: { 'sticky-top': true, 'reuse-identifier': 'row' },
  });
  const el = api.__GetElementByAttrSlot(item, 0) as LynxElement;
  expect(el.getAttribute('sticky-top')).toBe('true');
  expect(el.hasAttribute('reuse-identifier')).toBe(false);
  api.__SetListItemInfoOfTemplate(item, {});
  expect(el.hasAttribute('sticky-top')).toBe(false);
});

it('keeps list metadata on raw text without writing element attributes', () => {
  const { api, page, tree } = setup();
  const options = { __listItemPlatformInfo: { 'item-key': 'a' } };
  const raw = api.__CreateElementTemplate(
    '_et_builtin_raw_text',
    'lazy',
    ['A'],
    [],
    1,
    options,
  );
  api.__InsertNodeToElementTemplate(page, 0, raw);
  expect(api.__SerializeElementTemplate(raw)).toMatchObject({
    options,
    bundleUrl: 'lazy',
  });
  api.__SetListItemInfoOfTemplate(raw, { 'item-key': 'b' });
  expect(api.__SerializeElementTemplate(raw)).toMatchObject({
    options: { __listItemPlatformInfo: { 'item-key': 'b' } },
  });
  expect(tree.root?.textContent).toBe('A');
});

it('rejects unsupported input and invalid tree operations before detaching a child', () => {
  expect(() => setup(new Uint8Array(1) as unknown as Record<string, unknown>))
    .toThrow(/JSON/);
  const { api, page, text, tree } = setup();
  expect(() => api.__CreateTypedElementTemplate('raw-text', null, null, 1))
    .toThrow(
      /Unsupported/,
    );
  expect(() => api.__CreateElementTemplate('missing', null, [], [], 1)).toThrow(
    /Unknown/,
  );
  const card = api.__CreateElementTemplate('card', null, [], null, 1);
  api.__InsertNodeToElementTemplate(page, 0, card);
  const a = text(2, 'A');
  api.__InsertNodeToElementTemplate(card, 1, a);
  expect(() => api.__InsertNodeToElementTemplate(card, 0, card)).toThrow(
    /Cyclic/,
  );
  expect(() => api.__InsertNodeToElementTemplate(page, 0, card, a)).toThrow(
    /reference/,
  );
  expect(() => api.__SetAttributeOfElementTemplate(card, 5, false)).toThrow(
    /slot/,
  );
  expect(() => api.__RemoveNodeFromElementTemplate(card, 0, a)).toThrow(
    /child/,
  );
  expect(() => api.__InsertNodeToElementTemplate(card, -1, a)).toThrow(/slot/);
  expect(() => api.__InsertNodeToElementTemplate(page, 1, a)).toThrow(/slot/);
  expect(tree.root?.textContent).toBe('A!');
});

it('submits logical list changes once per flush and forwards item UIDs instead of signs', () => {
  const { api, page } = setup();
  const callback = vi.fn();
  const recycle = vi.fn();
  const options = { __listItemPlatformInfo: { 'item-key': 'a' } };
  const a = api.__CreateElementTemplate('item', null, [], [], -2, options);
  const b = api.__CreateElementTemplate('item', null, [], [], -3);
  const list = api.__CreateTypedElementTemplate(
    'list',
    {
      'component-at-index': callback,
      'enqueue-component': recycle,
      id: 'list',
    },
    [[a, b]],
    -1,
  );
  api.__InsertNodeToElementTemplate(page, 0, list);
  const root = api.__GetElementByAttrSlot(list, 0) as LynxElement & {
    componentAtIndex: (...args: unknown[]) => number;
    enqueueComponent: (...args: unknown[]) => void;
  };
  const changes = () =>
    JSON.parse(root.getAttribute('update-list-info')!) as unknown[];
  expect(root.children.length).toBe(0);
  const snapshot = api.__SerializeElementTemplate(page);
  expect(snapshot).toMatchObject({
    childSlots: [[{
      tag: 'list',
      attributes: { id: 'list' },
      childSlots: [[{ uid: -2, options }, { uid: -3 }]],
    }]],
  });
  expect(changes()).toEqual([{
    insertAction: [{ position: 0, type: 'item', 'item-key': 'a' }, {
      position: 1,
      type: 'item',
    }],
    removeAction: [],
    updateAction: [],
  }]);
  const sign = root.componentAtIndex(root, 23, 0, 17);
  expect(callback).toHaveBeenCalledWith(-1, -2);
  root.enqueueComponent(root, 23, sign);
  expect(recycle).toHaveBeenCalledWith(-1, -2);
  api.__SetListItemInfoOfTemplate(a, { 'item-key': 'next' });
  api.__RemoveNodeFromElementTemplate(list, 0, b);
  // A delayed cell request still addresses the submitted list until flush.
  root.componentAtIndex(root, 23, 1, 18);
  expect(callback).toHaveBeenLastCalledWith(-1, -3);
  api.__FlushElementTree();
  expect(() => root.componentAtIndex(root, 23, 1, 19)).toThrow(
    /Invalid list index/,
  );
  expect(changes()).toHaveLength(2);
  expect(changes()[1]).toEqual({
    removeAction: [1],
    insertAction: [],
    updateAction: [{
      type: 'item',
      from: 0,
      to: 0,
      flush: false,
      'item-key': 'next',
    }],
  });
  expect(api.__SerializeElementTemplate(a)).toMatchObject({
    options: { __listItemPlatformInfo: { 'item-key': 'next' } },
  });
});

it.each([false, true])(
  'mounts list items in the requested batch order (asyncFlush=%s)',
  asyncFlush => {
    const { api } = setup();
    const createList = vi.spyOn(api, '__CreateList');
    const mount = vi.fn();
    const recycle = vi.fn();
    const a = api.__CreateTypedElementTemplate('list-item', null, null, -2);
    const b = api.__CreateTypedElementTemplate('list-item', null, null, -3);
    const list = api.__CreateTypedElementTemplate(
      'list',
      { 'component-at-index': mount, 'enqueue-component': recycle },
      [[a, b]],
      -1,
    );
    api.__FlushElementTree();
    const root = api.__GetElementByAttrSlot(list, 0)!;
    const aRoot = api.__GetElementByAttrSlot(a, 0)!;
    const bRoot = api.__GetElementByAttrSlot(b, 0)!;
    const aSign = api.__GetElementUniqueID(aRoot);
    const bSign = api.__GetElementUniqueID(bRoot);
    const [, , enqueue, , mountBatch] = createList.mock.calls[0]!;
    const flush = vi.spyOn(api, '__FlushElementTree');

    mountBatch(root, 23, [1, 0], [17, 18], false, asyncFlush);

    expect(mount.mock.calls).toEqual([[-1, -3], [-1, -2]]);
    expect(flush).toHaveBeenCalledTimes(asyncFlush ? 3 : 1);
    if (asyncFlush) {
      expect(flush.mock.calls[0]![0]).toBe(bRoot);
      expect(flush.mock.calls[1]![0]).toBe(aRoot);
      expect(flush.mock.calls.slice(0, 2).map(([, options]) => options))
        .toEqual([{ asyncFlush: true }, { asyncFlush: true }]);
    }
    expect(flush).toHaveBeenLastCalledWith(root, {
      triggerLayout: true,
      operationIDs: [17, 18],
      elementIDs: [bSign, aSign],
      listID: 23,
    });

    enqueue(root, 23, aSign);
    enqueue(root, 23, bSign);
    expect(recycle.mock.calls).toEqual([[-1, -2], [-1, -3]]);
  },
);

it('applies prepared main-thread event and gesture slots', () => {
  const { api } = setup();
  const event = { type: 'worklet', value: { _wkltId: 'handler' } };
  const gesture = {
    type: 'gesture',
    value: [{ id: 7, type: 2, callbacks: [], config: {}, relationMap: {} }],
  };
  const card = api.__CreateElementTemplate(
    'card',
    null,
    [null, { 'main-thread:bindtap': event, 'main-thread:gesture': gesture }],
    [],
    -1,
  );
  const view = api.__GetElementByAttrSlot(card, 1) as LynxElement;
  expect(view.gesture).toMatchObject({ id: 7, type: 2 });
  expect(view.eventMap?.['bindEvent:tap']).toBeDefined();
  api.__SetAttributeOfElementTemplate(card, 1, {});
  expect(view.gesture).toBeUndefined();
  expect(view.eventMap?.['bindEvent:tap']).toBeUndefined();
});

it('keeps flatten disabled until the last gesture is removed', () => {
  const { api } = setup();
  const gesture = {
    type: 'gesture',
    value: [{ id: 7, type: 2, callbacks: [], config: {}, relationMap: {} }],
  };
  const attrs = { 'main-thread:gesture': gesture, flatten: true };
  const node = api.__CreateTypedElementTemplate('view', attrs, null, 1);
  const el = api.__GetElementByAttrSlot(node, 0) as LynxElement;
  expect(el.getAttribute('flatten')).toBe('false');
  api.__SetAttributeOfElementTemplate(node, 0, {
    'main-thread:gesture': gesture,
  });
  api.__SetAttributeOfElementTemplate(node, 0, attrs);
  expect(el.getAttribute('flatten')).toBe('false');
  api.__SetAttributeOfElementTemplate(node, 0, { flatten: true });
  expect(el.getAttribute('flatten')).toBe('true');
});

it.each(['bindtap', 'main-thread:bindtap'] as const)(
  'restores the surviving event handler when removing %s',
  key => {
    const { api } = setup();
    const attrs = {
      bindtap: 'cross-thread',
      'main-thread:bindtap': { type: 'worklet', value: { _wkltId: 'tap' } },
    };
    const node = api.__CreateTypedElementTemplate('view', attrs, null, 1);
    const root = api.__GetElementByAttrSlot(node, 0);
    const add = vi.spyOn(api, '__AddEvent');
    const other = key === 'bindtap' ? 'main-thread:bindtap' : 'bindtap';
    api.__SetAttributeOfElementTemplate(node, 0, { [other]: attrs[other] });
    expect(add.mock.calls).toEqual([
      [root, 'bindEvent', 'tap', undefined],
      [root, 'bindEvent', 'tap', attrs[other]],
    ]);
    add.mockClear();
    api.__SetAttributeOfElementTemplate(node, 0, { [key]: attrs[key] });
    expect(add.mock.calls).toEqual([
      [root, 'bindEvent', 'tap', undefined],
      [root, 'bindEvent', 'tap', attrs[key]],
    ]);
  },
);

it('keeps ordinary ref selector tokens separate from main-thread element lookup', () => {
  const { api } = setup();
  const card = api.__CreateElementTemplate(
    'card',
    null,
    [null, { ref: '-1-1' }],
    null,
    -1,
  );
  const root = api.__GetElementByAttrSlot(card, 1) as LynxElement;
  expect(root.getAttribute('ref')).toBe('-1-1');
  expect(root.firstChild).toBe(api.__GetElementByAttrSlot(card, 3));
  api.__SetAttributeOfElementTemplate(card, 1, {});
  expect(root.hasAttribute('ref')).toBe(false);
  expect(() => api.__SetAttribute(root, 'ref', vi.fn())).toThrow();
});
