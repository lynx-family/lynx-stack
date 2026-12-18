// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { resetElementTemplateCommitState } from '../../../../src/element-template/background/commit-hook.js';
import { destroyElementTemplateBackgroundRuntime } from '../../../../src/element-template/background/destroy.js';
import {
  BackgroundElementTemplateInstance,
  BackgroundListElementTemplateInstance,
  BackgroundPageRootInstance,
  BackgroundTypedElementTemplateInstance,
  BUILTIN_RAW_TEXT_TEMPLATE_KEY,
  pageElementTemplateRoot,
} from '../../../../src/element-template/background/instance.js';
import { backgroundElementTemplateInstanceManager } from '../../../../src/element-template/background/manager.js';
import { clearEventState, getEventHandlerForEventValue } from '../../../../src/element-template/prop-adapters/event.js';
import { ElementTemplateUpdateOps } from '../../../../src/element-template/protocol/opcodes.js';
import {
  adaptEventAttrSlot,
  adaptMTEventAttrSlot,
  adaptMTRefAttrSlot,
  adaptRefAttrSlot,
  adaptSpreadAttrSlot,
  clearEtAttrPlanMap,
} from '../../../../src/element-template/runtime/template/attr-slot-plan.js';
import { clearRefState, flushPendingRefs } from '../../../../src/element-template/prop-adapters/ref.js';
import { hydrateBackground } from '../../test-utils/debug/hydrate.js';
import { setEtAttrPlan } from '../../test-utils/attr-slot-plan.js';

function createTextNode(text: string): BackgroundElementTemplateInstance {
  return new BackgroundElementTemplateInstance(BUILTIN_RAW_TEXT_TEMPLATE_KEY, [text]);
}

describe('BackgroundElementTemplateInstance', () => {
  beforeEach(() => {
    globalThis.__MAIN_THREAD__ = false;
    globalThis.__BACKGROUND__ = true;
    backgroundElementTemplateInstanceManager.clear();
    backgroundElementTemplateInstanceManager.nextId = 0;
    clearEtAttrPlanMap();
    clearEventState();
    clearRefState();
    resetElementTemplateCommitState();
  });

  it('should create an instance with correct type and id', () => {
    const instance = new BackgroundElementTemplateInstance('view');
    expect(instance.type).toBe('view');
    expect(instance.instanceId).toBe(1);
  });

  it('should increment id for new instances', () => {
    const instance1 = new BackgroundElementTemplateInstance('view');
    const instance2 = new BackgroundElementTemplateInstance('text');
    expect(instance1.instanceId).toBe(1);
    expect(instance2.instanceId).toBe(2);
  });

  it('does not emit create before hydration', () => {
    pageElementTemplateRoot.patch = [];

    new BackgroundElementTemplateInstance('image', ['logo.png']);

    expect(pageElementTemplateRoot.patch).toEqual([]);
  });

  it('routes hydrated logical root child patches through the native page handle', () => {
    const root = new BackgroundPageRootInstance();
    expect(root).toBeInstanceOf(BackgroundTypedElementTemplateInstance);
    expect(root.type).toBe('page');
    expect(root.instanceId).toBe(0);
    expect(backgroundElementTemplateInstanceManager.get(0)).toBe(root);
    const child = new BackgroundElementTemplateInstance('_et_child');
    pageElementTemplateRoot.hydrated = true;
    pageElementTemplateRoot.patch = [];

    root.appendChild(child);

    expect(pageElementTemplateRoot.patch).toEqual([
      ElementTemplateUpdateOps.createTemplate,
      child.instanceId,
      '_et_child',
      null,
      [],
      [],
      null,
      ElementTemplateUpdateOps.insertNode,
      0,
      0,
      child.instanceId,
      0,
      null,
    ]);

    pageElementTemplateRoot.patch = [];
    root.removeChild(child);

    expect(pageElementTemplateRoot.patch).toEqual([
      ElementTemplateUpdateOps.removeNode,
      0,
      0,
      child.instanceId,
      [child.instanceId],
    ]);
  });

  it('keeps authored page attrs on the root and ignores stale helper cleanup', () => {
    const root = new BackgroundPageRootInstance();
    const firstLifetime = {};
    const replacementLifetime = {};

    root.setAuthoredPageAttributes(firstLifetime, { id: 'first' });
    root.setAuthoredPageAttributes(replacementLifetime, { id: 'replacement' });
    root.clearAuthoredPageAttributes(firstLifetime);

    expect(root.getRawAttributeSlot(0)).toEqual({ id: 'replacement' });
    expect(root.getRawAttributeSlot(1)).toBeUndefined();

    pageElementTemplateRoot.hydrated = true;
    pageElementTemplateRoot.patch = [];
    root.clearAuthoredPageAttributes(replacementLifetime);

    expect(root.getRawAttributeSlot(0)).toBeNull();
    expect(pageElementTemplateRoot.patch).toEqual([
      ElementTemplateUpdateOps.setAttribute,
      0,
      0,
      null,
    ]);
  });

  it('reconciles authored page attrs after hydration', () => {
    const root = new BackgroundPageRootInstance();
    root.setAuthoredPageAttributes({}, { id: 'background' });
    pageElementTemplateRoot.patch = [];

    root.reconcileAuthoredPageAttributesOnHydration({ id: 'main-thread' });

    expect(pageElementTemplateRoot.patch).toEqual([
      ElementTemplateUpdateOps.setAttribute,
      0,
      0,
      { id: 'background' },
    ]);

    pageElementTemplateRoot.patch = [];
    root.reconcileAuthoredPageAttributesOnHydration({ id: 'background' });

    expect(pageElementTemplateRoot.patch).toEqual([]);
  });

  it('emits dedicated update commands for MTEvent and MTRef slots', () => {
    const instance = new BackgroundElementTemplateInstance('_et_mts_attrs');
    const event = { _wkltId: 'tap' };
    const ref = { _wvid: 7 };
    setEtAttrPlan('_et_mts_attrs', [
      0,
      adaptMTEventAttrSlot,
      1,
      adaptMTRefAttrSlot,
    ]);
    instance.markMaterializedByHydration();
    pageElementTemplateRoot.hydrated = true;
    pageElementTemplateRoot.patch = [];

    instance.setAttribute('attributeSlots', [event, ref, 'ordinary']);

    expect(pageElementTemplateRoot.patch).toEqual([
      ElementTemplateUpdateOps.setMainThreadEvent,
      instance.instanceId,
      0,
      { type: 'worklet', value: event },
      ElementTemplateUpdateOps.setMainThreadRef,
      instance.instanceId,
      1,
      { type: 'main-thread-ref', value: ref },
      ElementTemplateUpdateOps.setAttribute,
      instance.instanceId,
      2,
      'ordinary',
    ]);
  });

  it('removes the reserved page root registration on teardown', () => {
    const root = new BackgroundPageRootInstance();

    root.tearDown();

    expect(backgroundElementTemplateInstanceManager.get(0)).toBeUndefined();
  });

  it('creates exact list hosts through the list-specific background instance', () => {
    const doc = new BackgroundPageRootInstance().ownerDocument;
    expect(doc.createElement('list')).toBeInstanceOf(BackgroundListElementTemplateInstance);
    expect(doc.createElement('list')).toBeInstanceOf(BackgroundTypedElementTemplateInstance);
    expect(doc.createElement('_et_item')).toBeInstanceOf(BackgroundElementTemplateInstance);
    expect(doc.createElement('_et_item')).not.toBeInstanceOf(BackgroundTypedElementTemplateInstance);
  });

  it.each([0, 1500, -3.5, '1500', ''])('hydrates document text %j without rewriting unchanged content', (value) => {
    const text = new BackgroundPageRootInstance().ownerDocument.createTextNode(value);
    const serialized = { templateKey: BUILTIN_RAW_TEXT_TEMPLATE_KEY, uid: -10, attributeSlots: [String(value)] };
    expect(hydrateBackground(serialized, text)).toEqual([]);
    expect(text.attributeSlots).toEqual([String(value)]);
    pageElementTemplateRoot.hydrated = true;
    pageElementTemplateRoot.patch = [];
    text.data = String(value);
    expect(pageElementTemplateRoot.patch).toEqual([]);
    text.data = 'changed';
    expect(pageElementTemplateRoot.patch).toEqual([ElementTemplateUpdateOps.setAttribute, -10, 0, 'changed']);
  });

  it('emits exact list create with logical child slots and ref candidates', () => {
    const list = new BackgroundListElementTemplateInstance();
    const item = new BackgroundElementTemplateInstance('_et_list_item');
    list.setAttribute('attributes', { id: 'feed' });
    list.appendChild(item);
    pageElementTemplateRoot.patch = [];

    list.emitCreate();

    expect(pageElementTemplateRoot.patch).toEqual([
      ElementTemplateUpdateOps.createTypedElement,
      list.instanceId,
      'list',
      { id: 'feed' },
      [[item.instanceId]],
      null,
      ElementTemplateUpdateOps.updateTypedListItem,
      list.instanceId,
      {
        __etHandleRef: item.instanceId,
        type: '_et_list_item',
        platformInfo: null,
        subtreeHandleIds: [],
      },
    ]);

    pageElementTemplateRoot.patch = [];
    list.emitCreate();

    expect(pageElementTemplateRoot.patch).toEqual([]);
  });

  it('owns empty attributes in the generic typed attribute slot', () => {
    const typed = new BackgroundTypedElementTemplateInstance('x-host');
    pageElementTemplateRoot.patch = [];

    expect(typed.attributeSlots).toEqual([null]);

    typed.emitCreate();

    expect(pageElementTemplateRoot.patch).toEqual([
      ElementTemplateUpdateOps.createTypedElement,
      typed.instanceId,
      'x-host',
      null,
      null,
      null,
    ]);
  });

  it('prepares generic typed attributes through the slot-0 spread plan', () => {
    const handler = vi.fn();
    const ref = vi.fn();
    const typed = new BackgroundTypedElementTemplateInstance('x-host');
    typed.setAttribute('attributes', {
      bindtap: handler,
      className: 'card',
      ref,
    });
    flushPendingRefs();
    pageElementTemplateRoot.patch = [];

    typed.emitCreate();

    expect(typed.attributeSlots).toEqual([{
      bindtap: `${typed.instanceId}:0:bindtap`,
      class: 'card',
      ref: `${typed.instanceId}-0`,
    }]);
    expect(backgroundElementTemplateInstanceManager.getRawAttributeValueByEventValue(
      `${typed.instanceId}:0:bindtap`,
    )).toBe(handler);
    expect(ref).toHaveBeenCalledWith(expect.objectContaining({
      selector: `[ref=${typed.instanceId}-0]`,
    }));
    expect(pageElementTemplateRoot.patch).toEqual([
      ElementTemplateUpdateOps.createTypedElement,
      typed.instanceId,
      'x-host',
      {
        bindtap: `${typed.instanceId}:0:bindtap`,
        class: 'card',
        ref: `${typed.instanceId}-0`,
      },
      null,
      null,
    ]);

    pageElementTemplateRoot.patch = [];
    typed.emitCreate();

    expect(pageElementTemplateRoot.patch).toEqual([]);
  });

  it('retains inherited instance metadata on typed hosts', () => {
    const typed = new BackgroundTypedElementTemplateInstance('x-host');

    typed.setAttribute('__listItemPlatformInfo', { 'item-key': 'typed' });

    expect(typed.getListItemPlatformInfo()).toEqual({ 'item-key': 'typed' });
  });

  it('reports illegal typed element handle ids on create', () => {
    const oldReportError = lynx.reportError;
    const reportError = vi.fn();
    lynx.reportError = reportError;

    try {
      const typed = new BackgroundTypedElementTemplateInstance('x-host');
      typed.instanceId = 0;
      pageElementTemplateRoot.patch = [];

      typed.emitCreate();

      expect(pageElementTemplateRoot.patch).toEqual([]);
      expect(String(reportError.mock.calls[0]?.[0]?.message ?? '')).toContain('illegal handleId 0');
    } finally {
      lynx.reportError = oldReportError;
      (globalThis as { __LYNX_REPORT_ERROR_CALLS?: Error[] }).__LYNX_REPORT_ERROR_CALLS = [];
    }
  });

  it('patches hydrated typed attributes through slot 0', () => {
    const list = new BackgroundListElementTemplateInstance();
    const oldListId = list.instanceId;
    backgroundElementTemplateInstanceManager.updateId(oldListId, -10);
    list.markMaterializedByHydration();
    pageElementTemplateRoot.hydrated = true;
    pageElementTemplateRoot.patch = [];

    list.setAttribute('attributes', { id: 'next' });

    expect(pageElementTemplateRoot.patch).toEqual([
      ElementTemplateUpdateOps.setAttribute,
      -10,
      0,
      { id: 'next' },
    ]);
  });

  it('emits logical list insertions through the shared child slot commands', () => {
    const list = new BackgroundListElementTemplateInstance();
    const oldListId = list.instanceId;
    backgroundElementTemplateInstanceManager.updateId(oldListId, -10);
    list.markMaterializedByHydration();
    const first = new BackgroundElementTemplateInstance('_et_item_a');
    first.setAttribute('__listItemPlatformInfo', { 'item-key': 'a' });
    list.appendChild(first);
    const oldFirstId = first.instanceId;
    backgroundElementTemplateInstanceManager.updateId(oldFirstId, -11);
    first.markMaterializedByHydration();
    const second = new BackgroundElementTemplateInstance('_et_item_b');
    second.setAttribute('__listItemPlatformInfo', { 'item-key': 'b' });
    pageElementTemplateRoot.hydrated = true;
    pageElementTemplateRoot.patch = [];

    list.insertBefore(second, first);

    expect(pageElementTemplateRoot.patch).toEqual([
      ElementTemplateUpdateOps.createTemplate,
      second.instanceId,
      '_et_item_b',
      null,
      [],
      [],
      { __listItemPlatformInfo: { 'item-key': 'b' } },
      ElementTemplateUpdateOps.insertNode,
      -10,
      0,
      second.instanceId,
      -11,
      null,
    ]);
  });

  it('emits logical list updates when list item platform info changes', () => {
    const list = new BackgroundListElementTemplateInstance();
    const oldListId = list.instanceId;
    backgroundElementTemplateInstanceManager.updateId(oldListId, -10);
    list.markMaterializedByHydration();
    const item = new BackgroundElementTemplateInstance('_et_item_a');
    item.setAttribute('__listItemPlatformInfo', { 'item-key': 'a' });
    list.appendChild(item);
    const oldItemId = item.instanceId;
    backgroundElementTemplateInstanceManager.updateId(oldItemId, -11);
    item.markMaterializedByHydration();
    pageElementTemplateRoot.hydrated = true;
    pageElementTemplateRoot.patch = [];

    item.setAttribute('__listItemPlatformInfo', { 'item-key': 'a', 'estimated-height': 42 });

    expect(pageElementTemplateRoot.patch).toEqual([
      ElementTemplateUpdateOps.updateTypedListItem,
      -10,
      {
        __etHandleRef: -11,
        type: '_et_item_a',
        platformInfo: { 'item-key': 'a', 'estimated-height': 42 },
        subtreeHandleIds: null,
      },
    ]);
  });

  it('filters list item metadata in background create commands without changing ordinary attributes', () => {
    const platformInfo = {
      'reuse-identifier': '',
      'full-span': false,
      'item-key': 'a',
      'sticky-top': false,
      'sticky-bottom': true,
      'estimated-height': 0,
      'estimated-height-px': null,
      'estimated-main-axis-size-px': undefined,
      recyclable: false,
    };
    const attributes = {
      id: 'row',
      className: 'row-before',
      style: { height: 64 },
    };
    const handleTap = vi.fn();
    const metadata = {
      ...platformInfo,
      ...attributes,
      bindtap: handleTap,
      __spread: true,
      itemKey: 'camel-case',
    };
    const originalMetadata = { ...metadata };
    const item = new BackgroundElementTemplateInstance('_et_item_a', [attributes]);

    item.setAttribute('__listItemPlatformInfo', metadata);

    expect(item.getListItemPlatformInfo()).toStrictEqual(platformInfo);
    expect(item.getListItemPlatformInfo()).not.toBe(metadata);
    expect(metadata).toStrictEqual(originalMetadata);
    pageElementTemplateRoot.hydrated = true;
    pageElementTemplateRoot.patch = [];

    item.emitCreate();

    expect(pageElementTemplateRoot.patch).toStrictEqual([
      ElementTemplateUpdateOps.createTemplate,
      item.instanceId,
      '_et_item_a',
      null,
      [attributes],
      [],
      { __listItemPlatformInfo: platformInfo },
    ]);
    expect(item.attributeSlots[0]).toBe(attributes);
    expect(handleTap).not.toHaveBeenCalled();
  });

  it('ignores inherited platform info and does not rename ordinary metadata keys', () => {
    const metadata = Object.assign(
      Object.create({ 'item-key': 'inherited', 'reuse-identifier': 'inherited' }) as Record<string, unknown>,
      { 'estimated-height': 42, itemKey: 'camel-case', className: 'row' },
    );
    const item = new BackgroundElementTemplateInstance('_et_item_a');

    item.setAttribute('__listItemPlatformInfo', metadata);

    expect(item.getListItemPlatformInfo()).toEqual({ 'estimated-height': 42 });
    expect(Object.hasOwn(metadata, 'item-key')).toBe(false);
    expect(metadata['item-key']).toBe('inherited');
  });

  it('ignores ordinary prop changes but emits filtered list item platform info updates', () => {
    const list = new BackgroundListElementTemplateInstance();
    backgroundElementTemplateInstanceManager.updateId(list.instanceId, -10);
    list.markMaterializedByHydration();
    const metadata = {
      'item-key': 'a',
      'estimated-height': 42,
      className: 'row-before',
      style: { height: 64 },
      bindtap: vi.fn(),
    };
    const item = new BackgroundElementTemplateInstance('_et_item_a');
    item.setAttribute('__listItemPlatformInfo', metadata);
    list.appendChild(item);
    backgroundElementTemplateInstanceManager.updateId(item.instanceId, -11);
    item.markMaterializedByHydration();
    pageElementTemplateRoot.hydrated = true;
    pageElementTemplateRoot.patch = [];
    const changedProps = {
      ...metadata,
      id: 'next-row',
      className: 'row-after',
      style: { height: 80 },
      bindtap: vi.fn(),
      __spread: true,
    };

    item.setAttribute('__listItemPlatformInfo', changedProps);

    expect(item.getListItemPlatformInfo()).toEqual({ 'item-key': 'a', 'estimated-height': 42 });
    expect(pageElementTemplateRoot.patch).toEqual([]);

    item.setAttribute('__listItemPlatformInfo', { ...changedProps, 'estimated-height': 84 });

    expect(pageElementTemplateRoot.patch).toEqual([
      ElementTemplateUpdateOps.updateTypedListItem,
      -10,
      {
        __etHandleRef: -11,
        type: '_et_item_a',
        platformInfo: { 'item-key': 'a', 'estimated-height': 84 },
        subtreeHandleIds: null,
      },
    ]);
  });

  it('copies list item metadata before comparing a reused input object', () => {
    const list = new BackgroundListElementTemplateInstance();
    backgroundElementTemplateInstanceManager.updateId(list.instanceId, -10);
    list.markMaterializedByHydration();
    const metadata = { 'item-key': 'a', className: 'row' };
    const item = new BackgroundElementTemplateInstance('_et_item_a');
    item.setAttribute('__listItemPlatformInfo', metadata);
    list.appendChild(item);
    backgroundElementTemplateInstanceManager.updateId(item.instanceId, -11);
    item.markMaterializedByHydration();
    pageElementTemplateRoot.hydrated = true;
    pageElementTemplateRoot.patch = [];

    metadata['item-key'] = 'b';

    expect(item.getListItemPlatformInfo()).toEqual({ 'item-key': 'a' });

    item.setAttribute('__listItemPlatformInfo', metadata);

    expect(pageElementTemplateRoot.patch).toEqual([
      ElementTemplateUpdateOps.updateTypedListItem,
      -10,
      {
        __etHandleRef: -11,
        type: '_et_item_a',
        platformInfo: { 'item-key': 'b' },
        subtreeHandleIds: null,
      },
    ]);
  });

  it.each([null, undefined, {}, { className: 'row' }])('clears list item platform info once when set to %s', value => {
    const list = new BackgroundListElementTemplateInstance();
    backgroundElementTemplateInstanceManager.updateId(list.instanceId, -10);
    list.markMaterializedByHydration();
    const item = new BackgroundElementTemplateInstance('_et_item_a');
    item.setAttribute('__listItemPlatformInfo', { 'item-key': 'a' });
    list.appendChild(item);
    backgroundElementTemplateInstanceManager.updateId(item.instanceId, -11);
    item.markMaterializedByHydration();
    pageElementTemplateRoot.hydrated = true;
    pageElementTemplateRoot.patch = [];

    item.setAttribute('__listItemPlatformInfo', value);

    expect(pageElementTemplateRoot.patch).toEqual([
      ElementTemplateUpdateOps.updateTypedListItem,
      -10,
      {
        __etHandleRef: -11,
        type: '_et_item_a',
        platformInfo: {},
        subtreeHandleIds: null,
      },
    ]);

    pageElementTemplateRoot.patch = [];

    item.setAttribute('__listItemPlatformInfo', value);

    expect(pageElementTemplateRoot.patch).toEqual([]);
  });

  it('does not refresh list membership when adding a subtree without MTRefs', () => {
    const list = new BackgroundListElementTemplateInstance();
    backgroundElementTemplateInstanceManager.updateId(list.instanceId, -10);
    list.markMaterializedByHydration();
    const item = new BackgroundElementTemplateInstance('_et_item_a');
    item.setAttribute('__listItemPlatformInfo', { 'item-key': 'a' });
    list.appendChild(item);
    backgroundElementTemplateInstanceManager.updateId(item.instanceId, -11);
    item.markMaterializedByHydration();
    const child = new BackgroundElementTemplateInstance('_et_ref_child');
    pageElementTemplateRoot.hydrated = true;
    pageElementTemplateRoot.patch = [];

    item.appendChild(child);

    expect(pageElementTemplateRoot.patch).toEqual([
      ElementTemplateUpdateOps.createTemplate,
      child.instanceId,
      '_et_ref_child',
      null,
      [],
      [],
      null,
      ElementTemplateUpdateOps.insertNode,
      -11,
      0,
      child.instanceId,
      0,
      null,
    ]);
  });

  it('keeps typed list item remove and update silent before hydration', () => {
    const list = new BackgroundListElementTemplateInstance();
    backgroundElementTemplateInstanceManager.updateId(list.instanceId, -10);
    list.markMaterializedByHydration();
    const item = new BackgroundElementTemplateInstance('_et_item_a');
    list.appendChild(item);
    backgroundElementTemplateInstanceManager.updateId(item.instanceId, -11);
    item.markMaterializedByHydration();
    pageElementTemplateRoot.patch = [];

    item.setAttribute('__listItemPlatformInfo', { 'item-key': 'a' });
    list.removeChild(item);

    expect(pageElementTemplateRoot.patch).toEqual([]);
  });

  it('keeps hydrated list removal silent while the list holder is not materialized', () => {
    const list = new BackgroundListElementTemplateInstance();
    const item = new BackgroundElementTemplateInstance('_et_item_a');
    list.appendChild(item);
    pageElementTemplateRoot.hydrated = true;
    pageElementTemplateRoot.patch = [];

    list.removeChild(item);

    expect(pageElementTemplateRoot.patch).toEqual([]);
    expect(item.parent).toBeNull();
    expect(backgroundElementTemplateInstanceManager.get(item.instanceId)).toBeUndefined();
  });

  it('keeps hydrated cross-list moves silent until list holders are materialized', () => {
    const source = new BackgroundListElementTemplateInstance();
    const destination = new BackgroundListElementTemplateInstance();
    const item = new BackgroundElementTemplateInstance('_et_item_a');
    source.appendChild(item);
    pageElementTemplateRoot.hydrated = true;
    pageElementTemplateRoot.patch = [];

    destination.appendChild(item);

    expect(pageElementTemplateRoot.patch).toEqual([]);
    expect(source.childNodes).toEqual([]);
    expect(destination.childNodes).toEqual([item]);
    expect(backgroundElementTemplateInstanceManager.get(item.instanceId)).toBe(item);
  });

  it('queues lifetime cleanup when logically removing a hydrated list item', () => {
    const cleanup = vi.fn();
    const ref = vi.fn(() => cleanup);
    setEtAttrPlan('_et_item_a', [0, adaptRefAttrSlot]);
    const list = new BackgroundListElementTemplateInstance();
    backgroundElementTemplateInstanceManager.updateId(list.instanceId, -10);
    list.markMaterializedByHydration();
    const item = new BackgroundElementTemplateInstance('_et_item_a');
    list.appendChild(item);
    backgroundElementTemplateInstanceManager.updateId(item.instanceId, -11);
    item.markMaterializedByHydration();
    pageElementTemplateRoot.hydrated = true;
    item.setAttribute('attributeSlots', [ref]);
    flushPendingRefs();
    ref.mockClear();
    pageElementTemplateRoot.patch = [];

    list.removeChild(item);
    flushPendingRefs();

    expect(pageElementTemplateRoot.patch).toEqual([
      ElementTemplateUpdateOps.removeNode,
      -10,
      0,
      -11,
      [-11],
    ]);
    expect([...pageElementTemplateRoot.removals]).toEqual([item]);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(ref).not.toHaveBeenCalled();
  });

  it('keeps silent list removals out of lifetime cleanup', () => {
    const list = new BackgroundListElementTemplateInstance();
    backgroundElementTemplateInstanceManager.updateId(list.instanceId, -10);
    list.markMaterializedByHydration();
    const item = new BackgroundElementTemplateInstance('_et_item_a');
    list.appendChild(item);
    backgroundElementTemplateInstanceManager.updateId(item.instanceId, -11);
    item.markMaterializedByHydration();
    pageElementTemplateRoot.hydrated = true;
    pageElementTemplateRoot.patch = [];

    list.removeChild(item, true);

    expect(pageElementTemplateRoot.patch).toEqual([]);
    expect([...pageElementTemplateRoot.removals]).toEqual([]);
  });

  it('emits logical updates for both lists when an item moves across typed lists', () => {
    const oldList = new BackgroundListElementTemplateInstance();
    const newList = new BackgroundListElementTemplateInstance();
    backgroundElementTemplateInstanceManager.updateId(oldList.instanceId, -10);
    backgroundElementTemplateInstanceManager.updateId(newList.instanceId, -20);
    oldList.markMaterializedByHydration();
    newList.markMaterializedByHydration();
    const item = new BackgroundElementTemplateInstance('_et_item_a');
    item.setAttribute('__listItemPlatformInfo', { 'item-key': 'a' });
    oldList.appendChild(item);
    backgroundElementTemplateInstanceManager.updateId(item.instanceId, -11);
    item.markMaterializedByHydration();
    pageElementTemplateRoot.hydrated = true;
    pageElementTemplateRoot.patch = [];

    newList.appendChild(item);

    expect(pageElementTemplateRoot.patch).toEqual([
      ElementTemplateUpdateOps.removeNode,
      -10,
      0,
      -11,
      [],
      ElementTemplateUpdateOps.insertNode,
      -20,
      0,
      -11,
      0,
      null,
    ]);
  });

  it('refreshes list item subtree membership when Suspense restores a descendant', () => {
    setEtAttrPlan('_et_child', [0, adaptMTRefAttrSlot]);
    const list = new BackgroundListElementTemplateInstance();
    const item = new BackgroundElementTemplateInstance('_et_item');
    const detachedParent = new BackgroundElementTemplateInstance('div');
    const child = new BackgroundElementTemplateInstance('_et_child');
    list.appendChild(item);
    detachedParent.appendChild(child);
    pageElementTemplateRoot.hydrated = true;
    list.markMaterializedByHydration();
    item.markMaterializedByHydration();
    detachedParent.markMaterializedByHydration();
    child.markMaterializedByHydration();
    pageElementTemplateRoot.patch = [];

    item.appendChild(child);

    expect(detachedParent.childNodes).toEqual([]);
    expect(pageElementTemplateRoot.patch).toEqual([
      ElementTemplateUpdateOps.insertNode,
      item.instanceId,
      0,
      child.instanceId,
      0,
      null,
      ElementTemplateUpdateOps.updateTypedListItem,
      list.instanceId,
      {
        __etHandleRef: item.instanceId,
        type: '_et_item',
        platformInfo: null,
        subtreeHandleIds: [child.instanceId],
      },
    ]);
  });

  it('refreshes list item subtree membership when a descendant is removed', () => {
    setEtAttrPlan('_et_child', [0, adaptMTRefAttrSlot]);
    const list = new BackgroundListElementTemplateInstance();
    const item = new BackgroundElementTemplateInstance('_et_item');
    const child = new BackgroundElementTemplateInstance('_et_child');
    list.appendChild(item);
    item.appendChild(child);
    pageElementTemplateRoot.hydrated = true;
    list.markMaterializedByHydration();
    item.markMaterializedByHydration();
    child.markMaterializedByHydration();
    pageElementTemplateRoot.patch = [];

    item.removeChild(child);

    expect(pageElementTemplateRoot.patch).toEqual([
      ElementTemplateUpdateOps.removeNode,
      item.instanceId,
      0,
      child.instanceId,
      [child.instanceId],
      ElementTemplateUpdateOps.updateTypedListItem,
      list.instanceId,
      {
        __etHandleRef: item.instanceId,
        type: '_et_item',
        platformInfo: null,
        subtreeHandleIds: [],
      },
    ]);
  });

  it('emits structural and platform info updates for list mutations during one render', () => {
    const list = new BackgroundListElementTemplateInstance();
    backgroundElementTemplateInstanceManager.updateId(list.instanceId, -10);
    list.markMaterializedByHydration();
    const first = new BackgroundElementTemplateInstance('_et_item_a');
    const second = new BackgroundElementTemplateInstance('_et_item_b');
    const third = new BackgroundElementTemplateInstance('_et_item_c');
    list.appendChild(first);
    list.appendChild(second);
    backgroundElementTemplateInstanceManager.updateId(first.instanceId, -11);
    backgroundElementTemplateInstanceManager.updateId(second.instanceId, -12);
    first.markMaterializedByHydration();
    second.markMaterializedByHydration();
    pageElementTemplateRoot.hydrated = true;
    pageElementTemplateRoot.patch = [];

    list.insertBefore(third, second);
    list.removeChild(first);
    second.setAttribute('__listItemPlatformInfo', { 'item-key': 'b', 'full-span': true });

    expect(pageElementTemplateRoot.patch).toEqual([
      ElementTemplateUpdateOps.createTemplate,
      third.instanceId,
      '_et_item_c',
      null,
      [],
      [],
      null,
      ElementTemplateUpdateOps.insertNode,
      -10,
      0,
      third.instanceId,
      -12,
      null,
      ElementTemplateUpdateOps.removeNode,
      -10,
      0,
      -11,
      [-11],
      ElementTemplateUpdateOps.updateTypedListItem,
      -10,
      {
        __etHandleRef: -12,
        type: '_et_item_b',
        platformInfo: { 'item-key': 'b', 'full-span': true },
        subtreeHandleIds: null,
      },
    ]);
  });

  it('exposes DOM-compatible tree accessors for Preact removal paths', () => {
    const parent = new BackgroundElementTemplateInstance('view');
    const child = new BackgroundElementTemplateInstance('image');
    parent.appendChild(child);

    expect(parent.childNodes).toEqual([child]);

    pageElementTemplateRoot.hydrated = true;
    parent.markMaterializedByHydration();
    child.markMaterializedByHydration();
    pageElementTemplateRoot.patch = [];
    child.parentNode?.removeChild(child);

    expect(parent.childNodes).toEqual([]);
    expect(child.parentNode).toBeNull();
    expect(parent.childSlots[0]).toBeUndefined();
    expect(pageElementTemplateRoot.patch).toEqual([
      4,
      parent.instanceId,
      0,
      child.instanceId,
      [child.instanceId],
    ]);
  });

  describe('appendChild', () => {
    it('should append child correctly', () => {
      const parent = new BackgroundElementTemplateInstance('view');
      const child = new BackgroundElementTemplateInstance('text');
      parent.appendChild(child);

      expect(parent.firstChild).toBe(child);
      expect(parent.lastChild).toBe(child);
      expect(child.parent).toBe(parent);
    });

    it('should append multiple children correctly', () => {
      const parent = new BackgroundElementTemplateInstance('view');
      const child1 = new BackgroundElementTemplateInstance('text');
      const child2 = new BackgroundElementTemplateInstance('image');

      parent.appendChild(child1);
      parent.appendChild(child2);

      expect(parent.firstChild).toBe(child1);
      expect(parent.lastChild).toBe(child2);
      expect(child1.nextSibling).toBe(child2);
      expect(child2.previousSibling).toBe(child1);
    });

    it('should reparent child from old parent', () => {
      const parent1 = new BackgroundElementTemplateInstance('view');
      const parent2 = new BackgroundElementTemplateInstance('view');
      const child = new BackgroundElementTemplateInstance('text');

      parent1.appendChild(child);
      parent2.appendChild(child);

      expect(parent1.firstChild).toBeNull();
      expect(parent1.lastChild).toBeNull();
      expect(parent2.firstChild).toBe(child);
      expect(parent2.lastChild).toBe(child);
      expect(child.parent).toBe(parent2);
    });
  });

  describe('insertBefore', () => {
    it('should insert before existing child', () => {
      const parent = new BackgroundElementTemplateInstance('view');
      const child1 = new BackgroundElementTemplateInstance('text');
      const child2 = new BackgroundElementTemplateInstance('image');

      parent.appendChild(child1);
      parent.insertBefore(child2, child1);

      expect(parent.firstChild).toBe(child2);
      expect(parent.lastChild).toBe(child1);
      expect(child2.nextSibling).toBe(child1);
      expect(child1.previousSibling).toBe(child2);
    });

    it('should append if beforeChild is null', () => {
      const parent = new BackgroundElementTemplateInstance('view');
      const child = new BackgroundElementTemplateInstance('text');
      parent.insertBefore(child, null);

      expect(parent.firstChild).toBe(child);
      expect(parent.lastChild).toBe(child);
    });

    it('emits create with initialized attrs before inserting a post-hydration template', () => {
      const parent = new BackgroundElementTemplateInstance('view');
      parent.emitCreate();

      pageElementTemplateRoot.hydrated = true;
      pageElementTemplateRoot.patch = [];

      const child = new BackgroundElementTemplateInstance('image');
      child.setAttribute('attributeSlots', ['logo.png']);

      expect(pageElementTemplateRoot.patch).toEqual([]);

      parent.appendChild(child);

      expect(pageElementTemplateRoot.patch).toEqual([
        1,
        child.instanceId,
        'image',
        null,
        ['logo.png'],
        [],
        null,
        3,
        parent.instanceId,
        0,
        child.instanceId,
        0,
        null,
      ]);
    });

    it('queues direct ref attach when inserting a post-hydration template', () => {
      const ref = vi.fn();
      setEtAttrPlan('view', [0, adaptRefAttrSlot]);
      const parent = new BackgroundElementTemplateInstance('view');
      parent.emitCreate();

      pageElementTemplateRoot.hydrated = true;
      pageElementTemplateRoot.patch = [];

      const child = new BackgroundElementTemplateInstance('view');
      child.setAttribute('attributeSlots', [ref]);
      parent.appendChild(child);
      flushPendingRefs();

      expect(pageElementTemplateRoot.patch).toEqual([
        1,
        child.instanceId,
        'view',
        null,
        [`${child.instanceId}-0`],
        [],
        null,
        3,
        parent.instanceId,
        0,
        child.instanceId,
        0,
        null,
      ]);
      expect(ref).toHaveBeenCalledWith(expect.objectContaining({
        selector: `[ref=${child.instanceId}-0]`,
      }));
    });

    it('sends only MTRef-capable handles with a structural insert', () => {
      setEtAttrPlan('child', [0, adaptMTRefAttrSlot]);
      const parent = new BackgroundElementTemplateInstance('parent');
      parent.emitCreate();
      pageElementTemplateRoot.hydrated = true;
      pageElementTemplateRoot.patch = [];

      const child = new BackgroundElementTemplateInstance('child');
      const ordinaryDescendant = new BackgroundElementTemplateInstance('ordinary');
      child.appendChild(ordinaryDescendant);
      parent.appendChild(child);

      expect(pageElementTemplateRoot.patch[14]).toBe(ElementTemplateUpdateOps.insertNode);
      expect(pageElementTemplateRoot.patch.at(-1)).toEqual([child.instanceId]);
    });

    it('does not detach refs that never attached on a post-hydration unmaterialized subtree', () => {
      // Regression: post-hydration `setAttribute` runs with
      // ref publishing disabled on unmaterialized children (attach is deferred
      // to `emitCreate`). If `removeChild` unconditionally queues a cleanup,
      // the ref observes a spurious detach for an attach that never fired.
      const ref = vi.fn();
      setEtAttrPlan('view', [0, adaptRefAttrSlot]);
      pageElementTemplateRoot.hydrated = true;
      const parent = new BackgroundElementTemplateInstance('view');
      const child = new BackgroundElementTemplateInstance('view');
      child.setAttribute('attributeSlots', [ref]);
      parent.appendChild(child);
      flushPendingRefs();
      expect(ref).not.toHaveBeenCalled();

      parent.removeChild(child);
      flushPendingRefs();

      expect(ref).not.toHaveBeenCalled();
    });

    it('does not re-attach stable direct refs when moving an existing hydrated child', () => {
      const ref = vi.fn();
      setEtAttrPlan('view', [0, adaptRefAttrSlot]);
      const parent = new BackgroundElementTemplateInstance('view');
      const before = new BackgroundElementTemplateInstance('view');
      const child = new BackgroundElementTemplateInstance('view');
      child.setAttribute('attributeSlots', [ref]);
      parent.appendChild(before);
      parent.appendChild(child);

      pageElementTemplateRoot.hydrated = true;
      parent.markMaterializedByHydration();
      before.markMaterializedByHydration();
      child.markMaterializedByHydration();
      child.prepareAttributeSlotsForNative();
      flushPendingRefs();
      ref.mockClear();
      pageElementTemplateRoot.patch = [];

      parent.insertBefore(child, before);
      flushPendingRefs();

      expect(pageElementTemplateRoot.patch).toEqual([
        3,
        parent.instanceId,
        0,
        child.instanceId,
        before.instanceId,
        null,
      ]);
      expect(ref).not.toHaveBeenCalled();
    });

    it.each(['compiled', 'list'])('checks only the moved subtree root for creation under a %s parent', (parentKind) => {
      setEtAttrPlan('_et_leaf', [0, adaptMTRefAttrSlot]);
      const root = new BackgroundPageRootInstance();
      const parent = parentKind === 'list'
        ? new BackgroundListElementTemplateInstance()
        : new BackgroundElementTemplateInstance('_et_parent');
      const anchor = new BackgroundElementTemplateInstance('_et_anchor');
      const owner = new BackgroundElementTemplateInstance('_et_owner');
      const nested = new BackgroundElementTemplateInstance('_et_nested');
      const leaf = new BackgroundElementTemplateInstance('_et_leaf');
      nested.appendChild(leaf);
      owner.appendChild(nested);
      pageElementTemplateRoot.hydrated = true;
      root.appendChild(parent);
      parent.appendChild(anchor);
      parent.appendChild(owner);
      pageElementTemplateRoot.patch = [];

      const createCheck = vi.spyOn(BackgroundElementTemplateInstance.prototype, 'emitMainThreadCreateIfNeeded');
      try {
        parent.insertBefore(owner, anchor);

        expect(createCheck).toHaveBeenCalledTimes(1);
      } finally {
        createCheck.mockRestore();
      }
      expect(parent.childNodes).toEqual([owner, anchor]);
      expect(owner.firstChild).toBe(nested);
      expect(nested.firstChild).toBe(leaf);
      expect(pageElementTemplateRoot.patch).toEqual([
        ElementTemplateUpdateOps.insertNode,
        parent.instanceId,
        0,
        owner.instanceId,
        anchor.instanceId,
        parentKind === 'list' ? null : [leaf.instanceId],
      ]);
    });

    it('creates new descendants once when moving their materialized owner', () => {
      const ref = vi.fn();
      setEtAttrPlan('_et_ref_leaf', [0, adaptRefAttrSlot]);
      const root = new BackgroundPageRootInstance();
      const parent = new BackgroundElementTemplateInstance('_et_parent');
      const anchor = new BackgroundElementTemplateInstance('_et_anchor');
      const owner = new BackgroundElementTemplateInstance('_et_owner');
      pageElementTemplateRoot.hydrated = true;
      root.appendChild(parent);
      parent.appendChild(anchor);
      parent.appendChild(owner);
      pageElementTemplateRoot.patch = [];

      const nested = new BackgroundElementTemplateInstance('_et_nested');
      const leaf = new BackgroundElementTemplateInstance('_et_ref_leaf');
      leaf.setAttribute('attributeSlots', [ref]);
      nested.appendChild(leaf);
      flushPendingRefs();
      expect(ref).not.toHaveBeenCalled();
      expect(pageElementTemplateRoot.patch).toEqual([]);

      owner.appendChild(nested);
      parent.insertBefore(owner, anchor);
      flushPendingRefs();

      expect(pageElementTemplateRoot.patch).toEqual([
        ElementTemplateUpdateOps.createTemplate,
        leaf.instanceId,
        '_et_ref_leaf',
        null,
        [`${leaf.instanceId}-0`],
        [],
        null,
        ElementTemplateUpdateOps.createTemplate,
        nested.instanceId,
        '_et_nested',
        null,
        [],
        [[leaf.instanceId]],
        null,
        ElementTemplateUpdateOps.insertNode,
        owner.instanceId,
        0,
        nested.instanceId,
        0,
        null,
        ElementTemplateUpdateOps.insertNode,
        parent.instanceId,
        0,
        owner.instanceId,
        anchor.instanceId,
        null,
      ]);
      expect(ref).toHaveBeenCalledTimes(1);
      expect(ref).toHaveBeenCalledWith(expect.objectContaining({
        selector: `[ref=${leaf.instanceId}-0]`,
      }));
      expect(parent.childNodes).toEqual([owner, anchor]);
      expect(owner.firstChild).toBe(nested);
      expect(nested.firstChild).toBe(leaf);
    });

    it('defers nested slot inserts until the owner template is created', () => {
      const parent = new BackgroundElementTemplateInstance('view');
      parent.emitCreate();

      pageElementTemplateRoot.hydrated = true;
      pageElementTemplateRoot.patch = [];

      const owner = new BackgroundElementTemplateInstance('view');
      const nested = createTextNode('nested');
      owner.appendChild(nested);

      expect(pageElementTemplateRoot.patch).toEqual([]);

      parent.appendChild(owner);

      expect(pageElementTemplateRoot.patch).toEqual([
        1,
        nested.instanceId,
        BUILTIN_RAW_TEXT_TEMPLATE_KEY,
        null,
        ['nested'],
        [],
        null,
        1,
        owner.instanceId,
        'view',
        null,
        [],
        [[nested.instanceId]],
        null,
        3,
        parent.instanceId,
        0,
        owner.instanceId,
        0,
        null,
      ]);
    });

    it('skips sparse child slots when creating a post-hydration template recursively', () => {
      const parent = new BackgroundElementTemplateInstance('view');
      parent.emitCreate();

      pageElementTemplateRoot.hydrated = true;
      pageElementTemplateRoot.patch = [];

      const grandchild = new BackgroundElementTemplateInstance('view');
      grandchild.__slotIndex = 1;
      const child = new BackgroundElementTemplateInstance('view');
      child.appendChild(grandchild);

      parent.appendChild(child);

      const serializedSlots = pageElementTemplateRoot.patch[12] as unknown[];
      expect(pageElementTemplateRoot.patch[7]).toBe(1);
      expect(pageElementTemplateRoot.patch[8]).toBe(child.instanceId);
      expect(serializedSlots).toHaveLength(2);
      expect(0 in serializedSlots).toBe(false);
      expect(1 in serializedSlots).toBe(true);
      expect(serializedSlots[1]).toEqual([grandchild.instanceId]);
      expect(pageElementTemplateRoot.patch.slice(14)).toEqual([
        3,
        parent.instanceId,
        0,
        child.instanceId,
        0,
        null,
      ]);
    });

    it('creates nested list item subtrees before inserting a post-hydration list', () => {
      const parent = new BackgroundElementTemplateInstance('view');
      parent.emitCreate();

      pageElementTemplateRoot.hydrated = true;
      pageElementTemplateRoot.patch = [];

      const list = new BackgroundListElementTemplateInstance();
      const item = new BackgroundElementTemplateInstance('_et_item');
      const nested = new BackgroundElementTemplateInstance('_et_nested');
      item.appendChild(nested);
      list.appendChild(item);

      parent.appendChild(list);

      expect(pageElementTemplateRoot.patch).toEqual([
        ElementTemplateUpdateOps.createTemplate,
        nested.instanceId,
        '_et_nested',
        null,
        [],
        [],
        null,
        ElementTemplateUpdateOps.createTemplate,
        item.instanceId,
        '_et_item',
        null,
        [],
        [[nested.instanceId]],
        null,
        ElementTemplateUpdateOps.createTypedElement,
        list.instanceId,
        'list',
        null,
        [[item.instanceId]],
        null,
        ElementTemplateUpdateOps.updateTypedListItem,
        list.instanceId,
        {
          __etHandleRef: item.instanceId,
          type: '_et_item',
          platformInfo: null,
          subtreeHandleIds: [],
        },
        ElementTemplateUpdateOps.insertNode,
        parent.instanceId,
        0,
        list.instanceId,
        0,
        [list.instanceId],
      ]);
    });

    it('should move existing child if re-inserted', () => {
      const parent = new BackgroundElementTemplateInstance('view');
      const child1 = new BackgroundElementTemplateInstance('text');
      const child2 = new BackgroundElementTemplateInstance('image');

      parent.appendChild(child1);
      parent.appendChild(child2);
      // Move child2 before child1
      parent.insertBefore(child2, child1);

      expect(parent.firstChild).toBe(child2);
      expect(parent.lastChild).toBe(child1);
      expect(child2.nextSibling).toBe(child1);
    });

    it('should insert between two nodes', () => {
      const parent = new BackgroundElementTemplateInstance('view');
      const child1 = new BackgroundElementTemplateInstance('text');
      const child2 = new BackgroundElementTemplateInstance('image');
      const child3 = new BackgroundElementTemplateInstance('view');

      parent.appendChild(child1);
      parent.appendChild(child2);

      // Insert child3 before child2. child2 has previousSibling child1.
      parent.insertBefore(child3, child2);

      expect(parent.firstChild).toBe(child1);
      expect(parent.lastChild).toBe(child2);
      expect(child1.nextSibling).toBe(child3);
      expect(child3.nextSibling).toBe(child2);
      expect(child3.previousSibling).toBe(child1);
      expect(child2.previousSibling).toBe(child3);
    });

    it('should reparent child before target in new parent', () => {
      const parent1 = new BackgroundElementTemplateInstance('view');
      const parent2 = new BackgroundElementTemplateInstance('view');
      const child1 = new BackgroundElementTemplateInstance('text');
      const child2 = new BackgroundElementTemplateInstance('image');
      const mover = new BackgroundElementTemplateInstance('view');

      parent1.appendChild(mover);
      parent2.appendChild(child1);
      parent2.appendChild(child2);

      parent2.insertBefore(mover, child2);

      expect(parent1.firstChild).toBeNull();
      expect(parent1.lastChild).toBeNull();
      expect(parent2.firstChild).toBe(child1);
      expect(child1.nextSibling).toBe(mover);
      expect(mover.nextSibling).toBe(child2);
      expect(child2.previousSibling).toBe(mover);
      expect(mover.parent).toBe(parent2);
    });

    it('should reject a reference node from another parent', () => {
      const parent1 = new BackgroundElementTemplateInstance('view');
      const parent2 = new BackgroundElementTemplateInstance('view');
      const child = new BackgroundElementTemplateInstance('text');
      const foreign = new BackgroundElementTemplateInstance('image');

      parent1.appendChild(child);
      parent2.appendChild(foreign);

      expect(() => parent1.insertBefore(child, foreign)).toThrow(
        'Reference node is not a child of this parent',
      );
    });

    it('should reject inserting a node before itself', () => {
      const parent = new BackgroundElementTemplateInstance('view');
      const child = new BackgroundElementTemplateInstance('text');
      parent.appendChild(child);

      expect(() => parent.insertBefore(child, child)).toThrow(
        'Cannot insert a node before itself',
      );
    });

    it('emits beforeId=0 when the reference child lives in a different slot', () => {
      // Slot ordering is per-slot, so a beforeChild from another slot has no
      // meaning for the new child's position. Falling back to 0 keeps the
      // main-thread insert as an append within the destination slot.
      const parent = new BackgroundElementTemplateInstance('view');
      const slot0Anchor = new BackgroundElementTemplateInstance('view');
      slot0Anchor.__slotIndex = 0;
      parent.appendChild(slot0Anchor);

      pageElementTemplateRoot.hydrated = true;
      parent.markMaterializedByHydration();
      slot0Anchor.markMaterializedByHydration();
      pageElementTemplateRoot.patch = [];

      const newChild = new BackgroundElementTemplateInstance('text');
      newChild.__slotIndex = 1;

      parent.insertBefore(newChild, slot0Anchor);

      expect(pageElementTemplateRoot.patch).toEqual([
        ElementTemplateUpdateOps.createTemplate,
        newChild.instanceId,
        'text',
        null,
        [],
        [],
        null,
        ElementTemplateUpdateOps.insertNode,
        parent.instanceId,
        1,
        newChild.instanceId,
        0,
        null,
      ]);
    });

    it('keeps beforeId pointing at the reference child when slots match', () => {
      const parent = new BackgroundElementTemplateInstance('view');
      const anchor = new BackgroundElementTemplateInstance('view');
      anchor.__slotIndex = 1;
      parent.appendChild(anchor);

      pageElementTemplateRoot.hydrated = true;
      parent.markMaterializedByHydration();
      anchor.markMaterializedByHydration();
      pageElementTemplateRoot.patch = [];

      const newChild = new BackgroundElementTemplateInstance('text');
      newChild.__slotIndex = 1;

      parent.insertBefore(newChild, anchor);

      expect(pageElementTemplateRoot.patch).toEqual([
        ElementTemplateUpdateOps.createTemplate,
        newChild.instanceId,
        'text',
        null,
        [],
        [],
        null,
        ElementTemplateUpdateOps.insertNode,
        parent.instanceId,
        1,
        newChild.instanceId,
        anchor.instanceId,
        null,
      ]);
    });

    it('emits only the destination insert when moving a hydrated child across parents', () => {
      const source = new BackgroundElementTemplateInstance('view');
      const destination = new BackgroundElementTemplateInstance('view');
      const child = new BackgroundElementTemplateInstance('text');
      source.appendChild(child);
      pageElementTemplateRoot.hydrated = true;
      source.markMaterializedByHydration();
      destination.markMaterializedByHydration();
      child.markMaterializedByHydration();
      pageElementTemplateRoot.patch = [];

      destination.appendChild(child);

      expect(pageElementTemplateRoot.patch).toEqual([
        ElementTemplateUpdateOps.insertNode,
        destination.instanceId,
        0,
        child.instanceId,
        0,
        null,
      ]);
      expect(source.childNodes).toEqual([]);
      expect(destination.childNodes).toEqual([child]);
    });

    it('does not emit create for a root-handle child inserted after hydration', () => {
      const parent = new BackgroundElementTemplateInstance('view');
      parent.emitCreate();
      pageElementTemplateRoot.hydrated = true;

      const child = new BackgroundElementTemplateInstance('root');
      backgroundElementTemplateInstanceManager.values.delete(child.instanceId);
      child.instanceId = 0;
      pageElementTemplateRoot.patch = [];

      parent.appendChild(child);

      expect(pageElementTemplateRoot.patch).toHaveLength(6);
      expect(pageElementTemplateRoot.patch[0]).toBe(ElementTemplateUpdateOps.insertNode);
      expect(backgroundElementTemplateInstanceManager.get(0)).toBeUndefined();
    });

    it('recreates a detached materialized subtree before reattaching it', () => {
      const parent = new BackgroundElementTemplateInstance('view');
      const child = new BackgroundElementTemplateInstance('view');
      const grandchild = createTextNode('inside');
      child.appendChild(grandchild);
      parent.appendChild(child);

      pageElementTemplateRoot.hydrated = true;
      parent.markMaterializedByHydration();
      child.markMaterializedByHydration();
      grandchild.markMaterializedByHydration();
      pageElementTemplateRoot.patch = [];

      parent.removeChild(child);
      expect(pageElementTemplateRoot.patch).toEqual([
        ElementTemplateUpdateOps.removeNode,
        parent.instanceId,
        0,
        child.instanceId,
        [child.instanceId, grandchild.instanceId],
      ]);

      pageElementTemplateRoot.patch = [];
      parent.appendChild(child);

      expect(pageElementTemplateRoot.patch).toEqual([
        ElementTemplateUpdateOps.createTemplate,
        grandchild.instanceId,
        BUILTIN_RAW_TEXT_TEMPLATE_KEY,
        null,
        ['inside'],
        [],
        null,
        ElementTemplateUpdateOps.createTemplate,
        child.instanceId,
        'view',
        null,
        [],
        [[grandchild.instanceId]],
        null,
        ElementTemplateUpdateOps.insertNode,
        parent.instanceId,
        0,
        child.instanceId,
        0,
        null,
      ]);
    });

    it('recreates detached hydrated subtrees with native negative handles', () => {
      const parent = new BackgroundElementTemplateInstance('view');
      const child = new BackgroundElementTemplateInstance('view');
      const grandchild = createTextNode('inside');
      child.appendChild(grandchild);
      parent.appendChild(child);
      backgroundElementTemplateInstanceManager.updateId(child.instanceId, -2);
      backgroundElementTemplateInstanceManager.updateId(grandchild.instanceId, -3);

      pageElementTemplateRoot.hydrated = true;
      parent.markMaterializedByHydration();
      child.markMaterializedByHydration();
      grandchild.markMaterializedByHydration();

      parent.removeChild(child);
      pageElementTemplateRoot.patch = [];
      parent.appendChild(child);

      expect(pageElementTemplateRoot.patch).toEqual([
        ElementTemplateUpdateOps.createTemplate,
        -3,
        BUILTIN_RAW_TEXT_TEMPLATE_KEY,
        null,
        ['inside'],
        [],
        null,
        ElementTemplateUpdateOps.createTemplate,
        -2,
        'view',
        null,
        [],
        [[-3]],
        null,
        ElementTemplateUpdateOps.insertNode,
        parent.instanceId,
        0,
        -2,
        0,
        null,
      ]);
    });
  });

  describe('removeChild', () => {
    it('should remove child correctly', () => {
      const parent = new BackgroundElementTemplateInstance('view');
      const child = new BackgroundElementTemplateInstance('text');
      parent.appendChild(child);
      parent.removeChild(child);

      expect(parent.firstChild).toBeNull();
      expect(parent.lastChild).toBeNull();
      expect(child.parent).toBeNull();
    });

    it('should update siblings when removing middle child', () => {
      const parent = new BackgroundElementTemplateInstance('view');
      const child1 = new BackgroundElementTemplateInstance('text');
      const child2 = new BackgroundElementTemplateInstance('image');
      const child3 = new BackgroundElementTemplateInstance('view');

      parent.appendChild(child1);
      parent.appendChild(child2);
      parent.appendChild(child3);

      parent.removeChild(child2);

      expect(child1.nextSibling).toBe(child3);
      expect(child3.previousSibling).toBe(child1);
      expect(parent.firstChild).toBe(child1);
      expect(parent.lastChild).toBe(child3);
    });

    it('should update head when removing first child', () => {
      const parent = new BackgroundElementTemplateInstance('view');
      const child1 = new BackgroundElementTemplateInstance('text');
      const child2 = new BackgroundElementTemplateInstance('image');

      parent.appendChild(child1);
      parent.appendChild(child2);

      parent.removeChild(child1);

      expect(parent.firstChild).toBe(child2);
      expect(parent.lastChild).toBe(child2);
      expect(child2.previousSibling).toBeNull();
    });

    it('should update tail when removing last child', () => {
      const parent = new BackgroundElementTemplateInstance('view');
      const child1 = new BackgroundElementTemplateInstance('text');
      const child2 = new BackgroundElementTemplateInstance('image');

      parent.appendChild(child1);
      parent.appendChild(child2);

      parent.removeChild(child2);

      expect(parent.firstChild).toBe(child1);
      expect(parent.lastChild).toBe(child1);
      expect(child1.nextSibling).toBeNull();
    });

    it('should throw error if removing non-child', () => {
      const parent = new BackgroundElementTemplateInstance('view');
      const other = new BackgroundElementTemplateInstance('text');
      expect(() => parent.removeChild(other)).toThrow('Node is not a child of this parent');
    });

    it('emits remove ops when removing from a slot container', () => {
      const parent = new BackgroundElementTemplateInstance('view');
      const child = new BackgroundElementTemplateInstance('text');
      const grandchild = new BackgroundElementTemplateInstance('text');
      child.appendChild(grandchild);
      parent.appendChild(child);

      pageElementTemplateRoot.hydrated = true;
      parent.markMaterializedByHydration();
      child.markMaterializedByHydration();
      grandchild.markMaterializedByHydration();
      pageElementTemplateRoot.patch = [];
      parent.removeChild(child);

      expect(parent.childSlots[0]).toBeUndefined();
      expect(pageElementTemplateRoot.patch).toEqual([
        4,
        parent.instanceId,
        0,
        child.instanceId,
        [child.instanceId, grandchild.instanceId],
      ]);
      expect([...pageElementTemplateRoot.removals]).toEqual([child]);
    });

    it('queues direct ref cleanup when removing a hydrated subtree', () => {
      const cleanup = vi.fn();
      const ref = vi.fn(() => cleanup);
      setEtAttrPlan('view', [0, adaptRefAttrSlot]);
      const parent = new BackgroundElementTemplateInstance('view');
      const child = new BackgroundElementTemplateInstance('view');
      parent.appendChild(child);

      pageElementTemplateRoot.hydrated = true;
      parent.markMaterializedByHydration();
      child.markMaterializedByHydration();
      child.setAttribute('attributeSlots', [ref]);
      flushPendingRefs();
      ref.mockClear();
      pageElementTemplateRoot.patch = [];

      parent.removeChild(child);
      flushPendingRefs();

      expect(pageElementTemplateRoot.patch).toEqual([
        4,
        parent.instanceId,
        0,
        child.instanceId,
        [child.instanceId],
      ]);
      expect(cleanup).toHaveBeenCalledTimes(1);
      expect(ref).not.toHaveBeenCalled();
    });

    it('queues direct object ref cleanup when removing a hydrated subtree', () => {
      const ref = { current: null };
      setEtAttrPlan('view', [0, adaptRefAttrSlot]);
      const parent = new BackgroundElementTemplateInstance('view');
      const child = new BackgroundElementTemplateInstance('view');
      parent.appendChild(child);

      pageElementTemplateRoot.hydrated = true;
      parent.markMaterializedByHydration();
      child.markMaterializedByHydration();
      child.setAttribute('attributeSlots', [ref]);
      flushPendingRefs();
      expect(ref.current).toMatchObject({ selector: `[ref=${child.instanceId}-0]` });
      pageElementTemplateRoot.patch = [];

      parent.removeChild(child);
      flushPendingRefs();

      expect(ref.current).toBeNull();
    });

    it('queues all direct and spread ref cleanups when removing a hydrated subtree', () => {
      const directRef = vi.fn();
      const cleanup = vi.fn();
      const spreadRef = vi.fn(() => cleanup);
      setEtAttrPlan('view', [0, adaptRefAttrSlot, 1, adaptSpreadAttrSlot]);
      const parent = new BackgroundElementTemplateInstance('view');
      const child = new BackgroundElementTemplateInstance('view');
      parent.appendChild(child);

      pageElementTemplateRoot.hydrated = true;
      parent.markMaterializedByHydration();
      child.markMaterializedByHydration();
      child.setAttribute('attributeSlots', [directRef, { ref: spreadRef }]);
      flushPendingRefs();
      expect(directRef).toHaveBeenCalledTimes(1);
      expect(spreadRef).toHaveBeenCalledTimes(1);
      directRef.mockClear();
      spreadRef.mockClear();

      parent.removeChild(child);
      flushPendingRefs();

      expect(cleanup).toHaveBeenCalledTimes(1);
      expect(spreadRef).not.toHaveBeenCalled();
      expect(directRef).toHaveBeenCalledWith(null);
    });

    it('queues nested direct and spread ref cleanup when removing a hydrated subtree', () => {
      const childCleanup = vi.fn();
      const childRef = vi.fn(() => childCleanup);
      const directGrandchildRef = vi.fn();
      const grandchildCleanup = vi.fn();
      const grandchildSpreadRef = vi.fn(() => grandchildCleanup);
      setEtAttrPlan('view', [0, adaptRefAttrSlot, 1, adaptSpreadAttrSlot]);
      const parent = new BackgroundElementTemplateInstance('view');
      const child = new BackgroundElementTemplateInstance('view');
      const grandchild = new BackgroundElementTemplateInstance('view');
      child.appendChild(grandchild);
      parent.appendChild(child);

      pageElementTemplateRoot.hydrated = true;
      parent.markMaterializedByHydration();
      child.markMaterializedByHydration();
      grandchild.markMaterializedByHydration();
      child.setAttribute('attributeSlots', [childRef]);
      grandchild.setAttribute('attributeSlots', [
        directGrandchildRef,
        { ref: grandchildSpreadRef },
      ]);
      flushPendingRefs();
      expect(childRef).toHaveBeenCalledTimes(1);
      expect(directGrandchildRef).toHaveBeenCalledTimes(1);
      expect(grandchildSpreadRef).toHaveBeenCalledTimes(1);
      childRef.mockClear();
      directGrandchildRef.mockClear();
      grandchildSpreadRef.mockClear();
      pageElementTemplateRoot.patch = [];

      parent.removeChild(child);
      flushPendingRefs();

      expect(pageElementTemplateRoot.patch).toEqual([
        4,
        parent.instanceId,
        0,
        child.instanceId,
        [child.instanceId, grandchild.instanceId],
      ]);
      expect(childCleanup).toHaveBeenCalledTimes(1);
      expect(grandchildCleanup).toHaveBeenCalledTimes(1);
      expect(childRef).not.toHaveBeenCalled();
      expect(grandchildSpreadRef).not.toHaveBeenCalled();
      expect(directGrandchildRef).toHaveBeenCalledWith(null);
    });

    it('does not repeat direct function ref cleanup for detached subtrees on destroy', () => {
      const cleanup = vi.fn();
      const ref = vi.fn(() => cleanup);
      setEtAttrPlan('view', [0, adaptRefAttrSlot]);
      const parent = new BackgroundElementTemplateInstance('view');
      const child = new BackgroundElementTemplateInstance('view');
      parent.appendChild(child);

      pageElementTemplateRoot.hydrated = true;
      parent.markMaterializedByHydration();
      child.markMaterializedByHydration();
      child.setAttribute('attributeSlots', [ref]);
      flushPendingRefs();
      expect(ref).toHaveBeenCalledTimes(1);

      parent.removeChild(child);
      flushPendingRefs();
      expect(cleanup).toHaveBeenCalledTimes(1);

      destroyElementTemplateBackgroundRuntime();

      expect(cleanup).toHaveBeenCalledTimes(1);
      expect(ref).toHaveBeenCalledTimes(1);
    });

    it('does not emit patches for pre-hydration slot mutations', () => {
      const parent = new BackgroundElementTemplateInstance('view');
      const child = new BackgroundElementTemplateInstance('text');
      const childId = child.instanceId;

      pageElementTemplateRoot.patch = [];
      child.setAttribute('attributeSlots', ['pending']);
      parent.appendChild(child);
      parent.removeChild(child);

      expect(parent.childSlots[0]).toBeUndefined();
      expect(pageElementTemplateRoot.patch).toEqual([]);
      expect([...pageElementTemplateRoot.removals]).toEqual([]);
      expect(backgroundElementTemplateInstanceManager.get(childId)).toBeUndefined();
    });

    it('cleans pre-hydration direct refs when removing a slot child before hydrate', () => {
      const ref = { current: null };
      setEtAttrPlan('view', [0, adaptRefAttrSlot]);
      const parent = new BackgroundElementTemplateInstance('view');
      const child = new BackgroundElementTemplateInstance('view');
      const childId = child.instanceId;

      parent.appendChild(child);
      child.setAttribute('attributeSlots', [ref]);
      flushPendingRefs();
      expect(ref.current).toMatchObject({ selector: `[ref=${child.instanceId}-0]` });

      pageElementTemplateRoot.patch = [];
      parent.removeChild(child);
      flushPendingRefs();

      expect(ref.current).toBeNull();
      expect(parent.childSlots[0]).toBeUndefined();
      expect(pageElementTemplateRoot.patch).toEqual([]);
      expect(backgroundElementTemplateInstanceManager.get(childId)).toBeUndefined();
    });

    it('invokes a callback ref cleanup exactly once on pre-hydration removal', () => {
      // Regression: an earlier rewrite left a redundant `queueRefCleanupForSubtree`
      // inside the pre-hydration branch in addition to the unconditional one
      // emitted at the end of `removeChild`, so callback ref cleanups fired twice.
      const cleanup = vi.fn();
      const ref = vi.fn(() => cleanup);
      setEtAttrPlan('view', [0, adaptRefAttrSlot]);
      const parent = new BackgroundElementTemplateInstance('view');
      const child = new BackgroundElementTemplateInstance('view');
      parent.appendChild(child);
      child.setAttribute('attributeSlots', [ref]);
      flushPendingRefs();
      ref.mockClear();

      parent.removeChild(child);
      flushPendingRefs();

      expect(cleanup).toHaveBeenCalledTimes(1);
      expect(ref).not.toHaveBeenCalled();
    });

    it('supports silent removal from a slot container', () => {
      const parent = new BackgroundElementTemplateInstance('view');
      const child = new BackgroundElementTemplateInstance('text');
      parent.appendChild(child);

      pageElementTemplateRoot.hydrated = true;
      parent.markMaterializedByHydration();
      child.markMaterializedByHydration();

      parent.removeChild(child, true);

      expect(parent.childSlots[0]).toBeUndefined();
      expect(child.parent).toBeNull();
      expect(pageElementTemplateRoot.patch).toEqual([]);
      expect([...pageElementTemplateRoot.removals]).toEqual([]);
      expect(backgroundElementTemplateInstanceManager.get(child.instanceId)).toBe(child);
    });
  });

  it('should tear down correctly', () => {
    const parent = new BackgroundElementTemplateInstance('view');
    const child = new BackgroundElementTemplateInstance('text');
    parent.appendChild(child);

    const parentId = parent.instanceId;
    const childId = child.instanceId;

    expect(backgroundElementTemplateInstanceManager.get(parentId)).toBe(parent);
    expect(backgroundElementTemplateInstanceManager.get(childId)).toBe(child);

    parent.tearDown();

    // Check manager clean up
    expect(backgroundElementTemplateInstanceManager.get(parentId)).toBeUndefined();
    expect(backgroundElementTemplateInstanceManager.get(childId)).toBeUndefined();

    // Check reference clean up
    expect(parent.firstChild).toBeNull();
    expect(child.parent).toBeNull();
  });

  it('clears direct object refs when removing from the root container', () => {
    const ref = { current: null };
    setEtAttrPlan('view', [0, adaptRefAttrSlot]);
    const root = new BackgroundElementTemplateInstance('root');
    const instance = new BackgroundElementTemplateInstance('view');
    backgroundElementTemplateInstanceManager.updateId(instance.instanceId, -2);
    root.appendChild(instance);
    instance.markMaterializedByHydration();
    pageElementTemplateRoot.hydrated = true;
    instance.setAttribute('attributeSlots', [ref]);
    flushPendingRefs();
    expect(ref.current).toMatchObject({ selector: '[ref=-2-0]' });

    root.removeChild(instance);
    flushPendingRefs();

    expect(ref.current).toBeNull();
  });

  it('reports errors for compiled and List emitCreate with illegal handleId 0 in dev', () => {
    const lynxObj = globalThis.lynx as typeof lynx & { reportError?: (error: Error) => void };
    const oldReportError = lynxObj.reportError;
    const reportErrorSpy = vi.fn();
    lynxObj.reportError = reportErrorSpy;

    const instance = new BackgroundElementTemplateInstance('view');
    instance.instanceId = 0;
    instance.emitCreate();

    expect(reportErrorSpy).toHaveBeenCalledTimes(1);

    const list = new BackgroundListElementTemplateInstance();
    list.appendChild(new BackgroundElementTemplateInstance('_et_list_item'));
    list.instanceId = 0;
    pageElementTemplateRoot.patch = [];

    list.emitCreate();

    expect(reportErrorSpy).toHaveBeenCalledTimes(2);
    expect(pageElementTemplateRoot.patch).toEqual([]);

    lynxObj.reportError = oldReportError;
  });

  it('does not register the root handle when hydration marks it materialized', () => {
    const instance = new BackgroundElementTemplateInstance('root');
    const originalId = instance.instanceId;
    backgroundElementTemplateInstanceManager.values.delete(originalId);
    instance.instanceId = 0;

    instance.markMaterializedByHydration();

    expect(backgroundElementTemplateInstanceManager.get(0)).toBeUndefined();
    expect(backgroundElementTemplateInstanceManager.get(originalId)).toBeUndefined();
  });

  it('normalizes undefined attributeSlots before emitting create', () => {
    const instance = new BackgroundElementTemplateInstance('view');
    instance.setAttribute('attributeSlots', [undefined]);
    pageElementTemplateRoot.patch = [];

    instance.emitCreate();

    expect(pageElementTemplateRoot.patch).toEqual([
      1,
      instance.instanceId,
      'view',
      null,
      [null],
      [],
      null,
    ]);
  });

  it('queues direct ref attach when preparing hydrated attribute slots', () => {
    const ref = vi.fn();
    setEtAttrPlan('view', [0, adaptRefAttrSlot]);
    const instance = new BackgroundElementTemplateInstance('view', [ref]);
    backgroundElementTemplateInstanceManager.updateId(instance.instanceId, -2);

    instance.prepareAttributeSlotsForNative();
    flushPendingRefs();

    expect(instance.attributeSlots).toEqual(['-2-0']);
    expect(ref).toHaveBeenCalledWith(expect.objectContaining({
      selector: '[ref=-2-0]',
    }));
  });

  it('queues direct ref changes without emitting native ops when marker is unchanged', () => {
    const oldRef = vi.fn();
    const newRef = vi.fn();
    setEtAttrPlan('view', [0, adaptRefAttrSlot]);
    const instance = new BackgroundElementTemplateInstance('view');
    backgroundElementTemplateInstanceManager.updateId(instance.instanceId, -2);
    instance.markMaterializedByHydration();
    pageElementTemplateRoot.hydrated = true;

    instance.setAttribute('attributeSlots', [oldRef]);
    flushPendingRefs();
    oldRef.mockClear();
    pageElementTemplateRoot.patch = [];

    instance.setAttribute('attributeSlots', [newRef]);
    flushPendingRefs();

    expect(pageElementTemplateRoot.patch).toEqual([]);
    expect(oldRef).toHaveBeenCalledWith(null);
    expect(newRef).toHaveBeenCalledWith(expect.objectContaining({
      selector: '[ref=-2-0]',
    }));
  });

  it('queues spread ref attach/update/detach from raw ref identity', () => {
    const oldRef = vi.fn();
    const newRef = vi.fn();
    setEtAttrPlan('view', [0, adaptSpreadAttrSlot]);
    const instance = new BackgroundElementTemplateInstance('view');
    backgroundElementTemplateInstanceManager.updateId(instance.instanceId, -2);
    instance.markMaterializedByHydration();
    pageElementTemplateRoot.hydrated = true;

    instance.setAttribute('attributeSlots', [{ id: 'cta', ref: oldRef }]);
    flushPendingRefs();
    expect(instance.attributeSlots).toEqual([{ id: 'cta', ref: '-2-0' }]);
    expect(oldRef).toHaveBeenCalledWith(expect.objectContaining({
      selector: '[ref=-2-0]',
    }));
    oldRef.mockClear();
    pageElementTemplateRoot.patch = [];

    instance.setAttribute('attributeSlots', [{ id: 'cta-next', ref: oldRef }]);
    flushPendingRefs();

    expect(pageElementTemplateRoot.patch).toEqual([
      ElementTemplateUpdateOps.setAttribute,
      -2,
      0,
      { id: 'cta-next', ref: '-2-0' },
    ]);
    expect(oldRef).not.toHaveBeenCalled();
    pageElementTemplateRoot.patch = [];

    instance.setAttribute('attributeSlots', [{ id: 'cta-next', ref: newRef }]);
    flushPendingRefs();

    expect(pageElementTemplateRoot.patch).toEqual([]);
    expect(oldRef).toHaveBeenCalledWith(null);
    expect(newRef).toHaveBeenCalledWith(expect.objectContaining({
      selector: '[ref=-2-0]',
    }));
    newRef.mockClear();

    instance.setAttribute('attributeSlots', [{ id: 'cta-next' }]);
    flushPendingRefs();

    expect(newRef).toHaveBeenCalledWith(null);
  });

  it('queues direct and spread refs independently in descriptor order', () => {
    const directRef = vi.fn();
    const spreadRef = vi.fn();
    setEtAttrPlan('view', [0, adaptRefAttrSlot, 1, adaptSpreadAttrSlot]);
    const instance = new BackgroundElementTemplateInstance('view');
    backgroundElementTemplateInstanceManager.updateId(instance.instanceId, -2);
    instance.markMaterializedByHydration();
    pageElementTemplateRoot.hydrated = true;

    instance.setAttribute('attributeSlots', [directRef, { ref: spreadRef }]);
    flushPendingRefs();

    expect(instance.attributeSlots).toEqual(['-2-0', { ref: '-2-1' }]);
    expect(directRef).toHaveBeenCalledWith(expect.objectContaining({
      selector: '[ref=-2-0]',
    }));
    expect(spreadRef).toHaveBeenCalledWith(expect.objectContaining({
      selector: '[ref=-2-1]',
    }));

    directRef.mockClear();
    spreadRef.mockClear();
    instance.setAttribute('attributeSlots', [directRef, {}]);
    flushPendingRefs();

    expect(spreadRef).toHaveBeenCalledWith(null);
    expect(directRef).not.toHaveBeenCalled();
  });

  it.each(['direct', 'spread'])(
    'keeps shared %s ref cleanups isolated through hydration, moves and replacement',
    (kind) => {
      const cleanupA = vi.fn();
      const cleanupB = vi.fn();
      const replacementCleanup = vi.fn();
      const ref = vi.fn<(value: { selector: string } | null) => () => void>()
        .mockReturnValueOnce(cleanupA)
        .mockReturnValueOnce(cleanupB);
      const replacement = vi.fn(() => replacementCleanup);
      const slots = (value: unknown) => [kind === 'spread' ? { ref: value } : value];
      setEtAttrPlan('view', [0, kind === 'spread' ? adaptSpreadAttrSlot : adaptRefAttrSlot]);
      const parent = new BackgroundElementTemplateInstance('root');
      const childA = new BackgroundElementTemplateInstance('view');
      const childB = new BackgroundElementTemplateInstance('view');
      childA.setAttribute('attributeSlots', slots(ref));
      childB.setAttribute('attributeSlots', slots(ref));
      parent.appendChild(childA);
      parent.appendChild(childB);
      flushPendingRefs();

      expect(ref).toHaveBeenCalledTimes(2);
      expect(ref).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          selector: `[ref=${childA.instanceId}-0]`,
        }),
      );
      expect(ref).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          selector: `[ref=${childB.instanceId}-0]`,
        }),
      );
      expect(cleanupA).not.toHaveBeenCalled();
      expect(cleanupB).not.toHaveBeenCalled();
      const proxyA = ref.mock.calls[0]![0];
      const proxyB = ref.mock.calls[1]![0];

      hydrateBackground({
        templateKey: 'root',
        uid: -1,
        childSlots: [[
          {
            templateKey: 'view',
            uid: -2,
            attributeSlots: [kind === 'spread' ? { ref: '-2-0' } : '-2-0'],
          },
          {
            templateKey: 'view',
            uid: -3,
            attributeSlots: [kind === 'spread' ? { ref: '-3-0' } : '-3-0'],
          },
        ]],
      }, parent);
      pageElementTemplateRoot.hydrated = true;
      flushPendingRefs();

      expect(childA.instanceId).toBe(-2);
      expect(childB.instanceId).toBe(-3);
      expect(proxyA).toMatchObject({ selector: '[ref=-2-0]' });
      expect(proxyB).toMatchObject({ selector: '[ref=-3-0]' });
      expect(ref).toHaveBeenCalledTimes(2);
      expect(cleanupA).not.toHaveBeenCalled();
      expect(cleanupB).not.toHaveBeenCalled();

      parent.insertBefore(childB, childA);
      childA.setAttribute('attributeSlots', slots(ref));
      childB.setAttribute('attributeSlots', slots(ref));
      flushPendingRefs();

      expect(ref).toHaveBeenCalledTimes(2);
      expect(cleanupA).not.toHaveBeenCalled();
      expect(cleanupB).not.toHaveBeenCalled();

      childA.setAttribute('attributeSlots', slots(replacement));
      flushPendingRefs();

      expect(cleanupA).toHaveBeenCalledTimes(1);
      expect(cleanupB).not.toHaveBeenCalled();
      expect(replacement).toHaveBeenCalledTimes(1);
      expect(replacement).toHaveBeenCalledWith(expect.objectContaining({ selector: '[ref=-2-0]' }));
      expect(ref).toHaveBeenCalledTimes(2);

      parent.removeChild(childA);
      flushPendingRefs();

      expect(replacementCleanup).toHaveBeenCalledTimes(1);
      expect(cleanupA).toHaveBeenCalledTimes(1);
      expect(cleanupB).not.toHaveBeenCalled();

      parent.removeChild(childB);
      flushPendingRefs();

      expect(cleanupB).toHaveBeenCalledTimes(1);
      expect(cleanupA).toHaveBeenCalledTimes(1);
      expect(replacementCleanup).toHaveBeenCalledTimes(1);
      expect(ref).toHaveBeenCalledTimes(2);
      expect(replacement).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps a shared callback cleanup separate for direct and spread slots on the same instance', () => {
    const directCleanup = vi.fn();
    const spreadCleanup = vi.fn();
    const ref = vi.fn()
      .mockReturnValueOnce(directCleanup)
      .mockReturnValueOnce(spreadCleanup);
    setEtAttrPlan('view', [0, adaptRefAttrSlot, 1, adaptSpreadAttrSlot]);
    const instance = new BackgroundElementTemplateInstance('view');
    backgroundElementTemplateInstanceManager.updateId(instance.instanceId, -2);
    instance.markMaterializedByHydration();
    pageElementTemplateRoot.hydrated = true;

    instance.setAttribute('attributeSlots', [ref, { ref }]);
    flushPendingRefs();

    expect(ref).toHaveBeenCalledTimes(2);
    expect(ref).toHaveBeenNthCalledWith(1, expect.objectContaining({ selector: '[ref=-2-0]' }));
    expect(ref).toHaveBeenNthCalledWith(2, expect.objectContaining({ selector: '[ref=-2-1]' }));
    expect(directCleanup).not.toHaveBeenCalled();
    expect(spreadCleanup).not.toHaveBeenCalled();

    instance.setAttribute('attributeSlots', [null, { ref }]);
    flushPendingRefs();

    expect(directCleanup).toHaveBeenCalledTimes(1);
    expect(spreadCleanup).not.toHaveBeenCalled();
    expect(ref).toHaveBeenCalledTimes(2);

    instance.setAttribute('attributeSlots', [null, {}]);
    flushPendingRefs();

    expect(directCleanup).toHaveBeenCalledTimes(1);
    expect(spreadCleanup).toHaveBeenCalledTimes(1);
    expect(ref).toHaveBeenCalledTimes(2);
  });

  it('does not let explicit undefined spread refs detach sibling direct refs', () => {
    const directRef = vi.fn();
    setEtAttrPlan('view', [0, adaptRefAttrSlot, 1, adaptSpreadAttrSlot]);
    const instance = new BackgroundElementTemplateInstance('view');
    backgroundElementTemplateInstanceManager.updateId(instance.instanceId, -2);
    instance.markMaterializedByHydration();
    pageElementTemplateRoot.hydrated = true;

    instance.setAttribute('attributeSlots', [directRef, { ref: undefined }]);
    flushPendingRefs();

    expect(instance.attributeSlots).toEqual(['-2-0', { ref: null }]);
    expect(directRef).toHaveBeenCalledWith(expect.objectContaining({
      selector: '[ref=-2-0]',
    }));
  });

  it('keeps a stable direct ref attached while spread ref presence changes', () => {
    const ref = vi.fn();
    setEtAttrPlan('view', [0, adaptRefAttrSlot, 1, adaptSpreadAttrSlot]);
    const instance = new BackgroundElementTemplateInstance('view');
    backgroundElementTemplateInstanceManager.updateId(instance.instanceId, -2);
    instance.markMaterializedByHydration();
    pageElementTemplateRoot.hydrated = true;

    instance.setAttribute('attributeSlots', [ref, {}]);
    flushPendingRefs();
    expect(ref).toHaveBeenCalledWith(expect.objectContaining({
      selector: '[ref=-2-0]',
    }));
    ref.mockClear();

    instance.setAttribute('attributeSlots', [ref, { ref: undefined }]);
    flushPendingRefs();
    expect(ref).not.toHaveBeenCalled();
    ref.mockClear();

    instance.setAttribute('attributeSlots', [ref, {}]);
    flushPendingRefs();

    expect(instance.attributeSlots).toEqual(['-2-0', {}]);
    expect(ref).not.toHaveBeenCalled();
  });

  it('queues spread and later direct refs independently', () => {
    const spreadRef = vi.fn();
    const directRef = vi.fn();
    setEtAttrPlan('view', [0, adaptSpreadAttrSlot, 1, adaptRefAttrSlot]);
    const instance = new BackgroundElementTemplateInstance('view');
    backgroundElementTemplateInstanceManager.updateId(instance.instanceId, -2);
    instance.markMaterializedByHydration();
    pageElementTemplateRoot.hydrated = true;

    instance.setAttribute('attributeSlots', [{ ref: spreadRef }, directRef]);
    flushPendingRefs();

    expect(instance.attributeSlots).toEqual([{ ref: '-2-0' }, '-2-1']);
    expect(spreadRef).toHaveBeenCalledWith(expect.objectContaining({
      selector: '[ref=-2-0]',
    }));
    expect(directRef).toHaveBeenCalledWith(expect.objectContaining({
      selector: '[ref=-2-1]',
    }));
  });

  it('ignores legacy create options metadata props', () => {
    const instance = new BackgroundElementTemplateInstance('view');
    instance.setAttribute('options', {
      cssId: 100,
      entryName: 'lazy-entry',
      preserveMe: 'kept',
    });
    pageElementTemplateRoot.patch = [];

    instance.emitCreate();

    expect(pageElementTemplateRoot.patch).toEqual([
      1,
      instance.instanceId,
      'view',
      null,
      [],
      [],
      null,
    ]);
  });

  it('does not emit duplicate create ops for the same instance', () => {
    const instance = new BackgroundElementTemplateInstance('view');
    pageElementTemplateRoot.patch = [];

    instance.emitCreate();
    instance.emitCreate();

    expect(pageElementTemplateRoot.patch).toEqual([
      1,
      instance.instanceId,
      'view',
      null,
      [],
      [],
      null,
    ]);
  });

  it('ignores text writes for non-raw-text instances', () => {
    const instance = new BackgroundElementTemplateInstance('view');
    pageElementTemplateRoot.patch = [];

    instance.text = 'ignored';

    expect(instance.attributeSlots).toEqual([]);
    expect(pageElementTemplateRoot.patch).toEqual([]);
  });

  it('defers raw-text patches until inserting a post-hydration text node', () => {
    const parent = new BackgroundElementTemplateInstance('view');
    parent.emitCreate();

    pageElementTemplateRoot.hydrated = true;
    pageElementTemplateRoot.patch = [];

    const textNode = createTextNode('');
    textNode.text = 'deferred';

    expect(pageElementTemplateRoot.patch).toEqual([]);

    parent.appendChild(textNode);

    expect(pageElementTemplateRoot.patch).toEqual([
      1,
      textNode.instanceId,
      BUILTIN_RAW_TEXT_TEMPLATE_KEY,
      null,
      ['deferred'],
      [],
      null,
      3,
      parent.instanceId,
      0,
      textNode.instanceId,
      0,
      null,
    ]);
  });

  it('ignores spread-like shadow keys', () => {
    const instance = new BackgroundElementTemplateInstance('view');
    instance.setAttribute('__spread', { id: 'ignored' });
    instance.setAttribute('childSlots', []);
    instance.setAttribute('children', []);

    expect(instance.attributeSlots).toEqual([]);
    expect(instance.childSlots).toEqual([]);
  });
});

describe('Background raw-text instance', () => {
  it('should have correct type and text', () => {
    const textNode = createTextNode('hello');
    expect(textNode.type).toBe(BUILTIN_RAW_TEXT_TEMPLATE_KEY);
    expect(textNode.text).toBe('hello');
    expect(textNode.nodeType).toBe(3);
    expect(textNode.attributeSlots).toEqual(['hello']);
  });

  it('should update text via setAttribute', () => {
    const textNode = createTextNode('');
    textNode.setAttribute('0', 'world');
    expect(textNode.text).toBe('world');
    expect(textNode.attributeSlots).toEqual(['world']);

    textNode.setAttribute('data', 'demo');
    expect(textNode.text).toBe('demo');
    expect(textNode.attributeSlots).toEqual(['demo']);
  });

  it('should update text via data property', () => {
    const textNode = createTextNode('');
    textNode.data = 'world';
    expect(textNode.text).toBe('world');
    expect(textNode.data).toBe('world');
  });

  it('emits setAttribute when existing raw-text data changes after hydration', () => {
    const textNode = createTextNode('old');
    textNode.emitCreate();
    pageElementTemplateRoot.hydrated = true;
    pageElementTemplateRoot.patch = [];

    textNode.data = 'new';

    expect(textNode.attributeSlots).toEqual(['new']);
    expect(pageElementTemplateRoot.patch).toEqual([
      ElementTemplateUpdateOps.setAttribute,
      textNode.instanceId,
      0,
      'new',
    ]);
  });

  it('stringifies numeric raw-text slot values', () => {
    const textNode = new BackgroundElementTemplateInstance(
      BUILTIN_RAW_TEXT_TEMPLATE_KEY,
      [1 as unknown as string],
    );
    expect(textNode.text).toBe('1');
  });

  it('does not emit a patch when setting the same text value', () => {
    const textNode = createTextNode('same');
    pageElementTemplateRoot.patch = [];

    textNode.text = 'same';

    expect(textNode.attributeSlots).toEqual(['same']);
    expect(pageElementTemplateRoot.patch).toEqual([]);
  });

  it('should ignore non-slot attribute writes on raw-text nodes', () => {
    const textNode = createTextNode('');
    textNode.setAttribute('style', { color: 'red' });
    expect(textNode.attributeSlots).toEqual(['']);
  });
});

describe('BackgroundElementTemplateInstance Shadow State', () => {
  beforeEach(() => {
    globalThis.__MAIN_THREAD__ = false;
    globalThis.__BACKGROUND__ = true;
    backgroundElementTemplateInstanceManager.clear();
    backgroundElementTemplateInstanceManager.nextId = 0;
    clearEtAttrPlanMap();
    clearEventState();
    resetElementTemplateCommitState();
  });

  it('should cache attributeSlots without decoding compiled template attrs', () => {
    const instance = new BackgroundElementTemplateInstance('view');
    const slots = ['logo.png', { id: 'ignored' }] as const;

    instance.setAttribute('attributeSlots', [...slots]);

    expect(instance.attributeSlots).toEqual(slots);
  });

  it.each([false, true])('does not serialize attributes before materialization (hydrated=%s)', (isHydrated) => {
    const instance = new BackgroundElementTemplateInstance('view', [{ id: 'before' }]);
    if (isHydrated) {
      pageElementTemplateRoot.hydrated = true;
    }
    const nextSlots = [{ id: 'after' }];
    const stringify = vi.spyOn(JSON, 'stringify');
    try {
      instance.setAttribute('attributeSlots', nextSlots);

      expect(stringify).not.toHaveBeenCalled();
    } finally {
      stringify.mockRestore();
    }
    expect(instance.attributeSlots).toEqual(nextSlots);
    expect(pageElementTemplateRoot.patch).toEqual([]);

    const root = new BackgroundPageRootInstance();
    pageElementTemplateRoot.hydrated = true;
    root.appendChild(instance);

    expect(pageElementTemplateRoot.patch).toEqual([
      ElementTemplateUpdateOps.createTemplate,
      instance.instanceId,
      'view',
      null,
      nextSlots,
      [],
      null,
      ElementTemplateUpdateOps.insertNode,
      root.instanceId,
      0,
      instance.instanceId,
      0,
      null,
    ]);
  });

  it('keeps raw initial planned attribute slots for later native prepare', () => {
    setEtAttrPlan('view', [0, adaptEventAttrSlot]);
    const instance = new BackgroundElementTemplateInstance('view', [true]);
    instance.instanceId = -10;

    instance.prepareAttributeSlotsForNative();

    expect(instance.attributeSlots).toEqual(['-10:0:']);
  });

  it('emits null when an existing attribute slot is removed after hydration', () => {
    const instance = new BackgroundElementTemplateInstance('view', ['old']);
    instance.emitCreate();
    pageElementTemplateRoot.hydrated = true;
    pageElementTemplateRoot.patch = [];

    instance.setAttribute('attributeSlots', []);

    expect(instance.attributeSlots).toEqual([]);
    expect(pageElementTemplateRoot.patch).toEqual([
      ElementTemplateUpdateOps.setAttribute,
      instance.instanceId,
      0,
      null,
    ]);
  });

  it('does not patch equivalent null and undefined attribute slots after hydration', () => {
    const instance = new BackgroundElementTemplateInstance('view', [null]);
    instance.emitCreate();
    pageElementTemplateRoot.hydrated = true;
    pageElementTemplateRoot.patch = [];

    instance.setAttribute('attributeSlots', [undefined]);

    expect(instance.attributeSlots).toEqual([null]);
    expect(pageElementTemplateRoot.patch).toEqual([]);
  });

  it('prepares event attribute slots after hydration and resolves the handler by event value', () => {
    setEtAttrPlan('view', [0, adaptEventAttrSlot]);
    const instance = new BackgroundElementTemplateInstance('view');
    instance.emitCreate();
    pageElementTemplateRoot.hydrated = true;
    pageElementTemplateRoot.patch = [];

    const handler = vi.fn();
    instance.setAttribute('attributeSlots', [handler]);

    const eventValue = `${instance.instanceId}:0:`;
    expect(instance.attributeSlots).toEqual([eventValue]);
    expect(getEventHandlerForEventValue(eventValue)).toBe(handler);
    expect(pageElementTemplateRoot.patch).toEqual([
      ElementTemplateUpdateOps.setAttribute,
      instance.instanceId,
      0,
      eventValue,
    ]);
  });

  it('uses the latest raw event handler without patching native when the event value is unchanged', () => {
    setEtAttrPlan('view', [0, adaptEventAttrSlot]);
    const instance = new BackgroundElementTemplateInstance('view');
    instance.emitCreate();
    pageElementTemplateRoot.hydrated = true;

    const firstHandler = vi.fn();
    const secondHandler = vi.fn();
    instance.setAttribute('attributeSlots', [firstHandler]);
    pageElementTemplateRoot.patch = [];

    instance.setAttribute('attributeSlots', [secondHandler]);

    const eventValue = `${instance.instanceId}:0:`;
    expect(instance.attributeSlots).toEqual([eventValue]);
    expect(getEventHandlerForEventValue(eventValue)).toBe(secondHandler);
    expect(pageElementTemplateRoot.patch).toEqual([]);
  });

  it('drops a stale handler when an event slot becomes a non-function marker', () => {
    setEtAttrPlan('view', [0, adaptEventAttrSlot]);
    const instance = new BackgroundElementTemplateInstance('view');
    instance.emitCreate();
    pageElementTemplateRoot.hydrated = true;

    const handler = vi.fn();
    instance.setAttribute('attributeSlots', [handler]);
    const eventValue = `${instance.instanceId}:0:`;
    pageElementTemplateRoot.patch = [];

    instance.setAttribute('attributeSlots', [true]);

    expect(instance.attributeSlots).toEqual([eventValue]);
    expect(getEventHandlerForEventValue(eventValue)).toBeUndefined();
    expect(pageElementTemplateRoot.patch).toEqual([]);
  });

  it('removes the raw event handler and patches null when the event slot is cleared', () => {
    setEtAttrPlan('view', [0, adaptEventAttrSlot]);
    const instance = new BackgroundElementTemplateInstance('view');
    instance.emitCreate();
    pageElementTemplateRoot.hydrated = true;

    const handler = vi.fn();
    instance.setAttribute('attributeSlots', [handler]);
    const eventValue = `${instance.instanceId}:0:`;
    pageElementTemplateRoot.patch = [];

    instance.setAttribute('attributeSlots', [false]);

    expect(instance.attributeSlots).toEqual([null]);
    expect(getEventHandlerForEventValue(eventValue)).toBeUndefined();
    expect(pageElementTemplateRoot.patch).toEqual([
      ElementTemplateUpdateOps.setAttribute,
      instance.instanceId,
      0,
      null,
    ]);
  });

  it('emits prepared event values instead of handler functions in create payloads', () => {
    setEtAttrPlan('view', [0, adaptEventAttrSlot]);
    pageElementTemplateRoot.hydrated = true;
    const instance = new BackgroundElementTemplateInstance('view');
    const handler = vi.fn();
    instance.setAttribute('attributeSlots', [handler]);
    pageElementTemplateRoot.patch = [];

    instance.emitCreate();

    const eventValue = `${instance.instanceId}:0:`;
    expect(getEventHandlerForEventValue(eventValue)).toBe(handler);
    expect(pageElementTemplateRoot.patch).toEqual([
      ElementTemplateUpdateOps.createTemplate,
      instance.instanceId,
      'view',
      null,
      [eventValue],
      [],
      null,
    ]);
  });

  it('clears event handlers owned by an instance when it is torn down', () => {
    setEtAttrPlan('view', [0, adaptEventAttrSlot]);
    pageElementTemplateRoot.hydrated = true;
    const instance = new BackgroundElementTemplateInstance('view');
    const handler = vi.fn();
    instance.setAttribute('attributeSlots', [handler]);
    const eventValue = `${instance.instanceId}:0:`;

    instance.tearDown();

    expect(getEventHandlerForEventValue(eventValue)).toBeUndefined();
  });

  it('clears event handlers when the background runtime is destroyed', () => {
    setEtAttrPlan('view', [0, adaptEventAttrSlot]);
    pageElementTemplateRoot.hydrated = true;
    const instance = new BackgroundElementTemplateInstance('view');
    const handler = vi.fn();
    instance.setAttribute('attributeSlots', [handler]);
    const eventValue = `${instance.instanceId}:0:`;

    destroyElementTemplateBackgroundRuntime();

    expect(getEventHandlerForEventValue(eventValue)).toBeUndefined();
  });

  it.each([
    { key: 'name', initial: { name: 'spread-anchor' } },
    { key: 'flatten', initial: {} },
  ])('patches both explicit undefined and subsequent omission of spread $key after hydration', ({ key, initial }) => {
    // For <view flatten={true} {...phase.name} /> and <view flatten={false} {...phase.flatten} />,
    // the static flatten value stays in the template and slot 0 holds only the spread object.
    setEtAttrPlan('view', [0, adaptSpreadAttrSlot]);
    const instance = new BackgroundElementTemplateInstance('view');
    instance.setAttribute('attributeSlots', [initial]);
    instance.emitCreate();
    pageElementTemplateRoot.hydrated = true;
    pageElementTemplateRoot.patch = [];

    // Encode explicit undefined as null so the JSON comparison distinguishes slot 0 from {}.
    instance.setAttribute('attributeSlots', [{ [key]: undefined }]);
    expect(pageElementTemplateRoot.patch).toStrictEqual([
      ElementTemplateUpdateOps.setAttribute,
      instance.instanceId,
      0,
      { [key]: null },
    ]);

    // Send the entire slot again when { [key]: null } becomes {} so Native sees the key removal.
    pageElementTemplateRoot.patch = [];
    instance.setAttribute('attributeSlots', [{}]);
    expect(pageElementTemplateRoot.patch).toStrictEqual([
      ElementTemplateUpdateOps.setAttribute,
      instance.instanceId,
      0,
      {},
    ]);
  });

  it('prepares spread event keys after hydration and registers handlers by event value', () => {
    setEtAttrPlan('view', [0, adaptSpreadAttrSlot]);
    const instance = new BackgroundElementTemplateInstance('view');
    instance.emitCreate();
    pageElementTemplateRoot.hydrated = true;
    pageElementTemplateRoot.patch = [];

    const handleTap = vi.fn();
    const handleTouch = vi.fn();
    instance.setAttribute('attributeSlots', [{
      id: 'cta',
      bindtap: handleTap,
      catchtouchstart: handleTouch,
    }]);

    const bindtapValue = `${instance.instanceId}:0:bindtap`;
    const catchTouchValue = `${instance.instanceId}:0:catchtouchstart`;
    const preparedSpread = {
      id: 'cta',
      bindtap: bindtapValue,
      catchtouchstart: catchTouchValue,
    };
    expect(instance.attributeSlots).toEqual([preparedSpread]);
    expect(getEventHandlerForEventValue(bindtapValue)).toBe(handleTap);
    expect(getEventHandlerForEventValue(catchTouchValue)).toBe(handleTouch);
    expect(pageElementTemplateRoot.patch).toEqual([
      ElementTemplateUpdateOps.setAttribute,
      instance.instanceId,
      0,
      preparedSpread,
    ]);
  });

  it('updates spread event handlers without patching native when the prepared spread value is unchanged', () => {
    setEtAttrPlan('view', [0, adaptSpreadAttrSlot]);
    const instance = new BackgroundElementTemplateInstance('view');
    instance.emitCreate();
    pageElementTemplateRoot.hydrated = true;

    const firstHandler = vi.fn();
    const secondHandler = vi.fn();
    instance.setAttribute('attributeSlots', [{ id: 'cta', bindtap: firstHandler }]);
    pageElementTemplateRoot.patch = [];

    instance.setAttribute('attributeSlots', [{ id: 'cta', bindtap: secondHandler }]);

    const eventValue = `${instance.instanceId}:0:bindtap`;
    expect(instance.attributeSlots).toEqual([{ id: 'cta', bindtap: eventValue }]);
    expect(getEventHandlerForEventValue(eventValue)).toBe(secondHandler);
    expect(pageElementTemplateRoot.patch).toEqual([]);
  });

  it('patches the whole spread slot when event keys change and cleans removed handlers', () => {
    setEtAttrPlan('view', [0, adaptSpreadAttrSlot]);
    const instance = new BackgroundElementTemplateInstance('view');
    instance.emitCreate();
    pageElementTemplateRoot.hydrated = true;

    const handleTap = vi.fn();
    const handleTouch = vi.fn();
    instance.setAttribute('attributeSlots', [{ id: 'cta', bindtap: handleTap }]);
    const removedEventValue = `${instance.instanceId}:0:bindtap`;
    pageElementTemplateRoot.patch = [];

    instance.setAttribute('attributeSlots', [{ id: 'cta', catchtouchstart: handleTouch }]);

    const nextEventValue = `${instance.instanceId}:0:catchtouchstart`;
    const preparedSpread = { id: 'cta', catchtouchstart: nextEventValue };
    expect(instance.attributeSlots).toEqual([preparedSpread]);
    expect(getEventHandlerForEventValue(removedEventValue)).toBeUndefined();
    expect(getEventHandlerForEventValue(nextEventValue)).toBe(handleTouch);
    expect(pageElementTemplateRoot.patch).toEqual([
      ElementTemplateUpdateOps.setAttribute,
      instance.instanceId,
      0,
      preparedSpread,
    ]);
  });

  it('emits prepared spread values instead of handler functions in create payloads', () => {
    setEtAttrPlan('view', [0, adaptSpreadAttrSlot]);
    pageElementTemplateRoot.hydrated = true;
    const instance = new BackgroundElementTemplateInstance('view');
    const handleTap = vi.fn();
    instance.setAttribute('attributeSlots', [{ id: 'cta', bindtap: handleTap }]);
    pageElementTemplateRoot.patch = [];

    instance.emitCreate();

    const eventValue = `${instance.instanceId}:0:bindtap`;
    const preparedSpread = { id: 'cta', bindtap: eventValue };
    expect(getEventHandlerForEventValue(eventValue)).toBe(handleTap);
    expect(pageElementTemplateRoot.patch).toEqual([
      ElementTemplateUpdateOps.createTemplate,
      instance.instanceId,
      'view',
      null,
      [preparedSpread],
      [],
      null,
    ]);
  });

  it('clears spread event handlers owned by an instance when it is torn down', () => {
    setEtAttrPlan('view', [0, adaptSpreadAttrSlot]);
    pageElementTemplateRoot.hydrated = true;
    const instance = new BackgroundElementTemplateInstance('view');
    const handleTap = vi.fn();
    instance.setAttribute('attributeSlots', [{ bindtap: handleTap }]);
    const eventValue = `${instance.instanceId}:0:bindtap`;

    instance.tearDown();

    expect(getEventHandlerForEventValue(eventValue)).toBeUndefined();
  });

  it('clears spread event handlers when the background runtime is destroyed', () => {
    setEtAttrPlan('view', [0, adaptSpreadAttrSlot]);
    pageElementTemplateRoot.hydrated = true;
    const instance = new BackgroundElementTemplateInstance('view');
    const handleTap = vi.fn();
    instance.setAttribute('attributeSlots', [{ bindtap: handleTap }]);
    const eventValue = `${instance.instanceId}:0:bindtap`;

    destroyElementTemplateBackgroundRuntime();

    expect(getEventHandlerForEventValue(eventValue)).toBeUndefined();
  });
});

describe('BackgroundElementTemplateInstance slot-index children', () => {
  it('should clear the previous slot index when partId changes after attachment', () => {
    const root = new BackgroundElementTemplateInstance('element-template-view');
    const text = createTextNode('move');

    root.appendChild(text);

    text.__slotIndex = 1;

    expect(root.childSlots[0]).toBeUndefined();
    expect(root.childSlots[1]).toEqual([text]);
  });

  it('should detach a moved child from the old slot shadow state when reparenting', () => {
    const root = new BackgroundElementTemplateInstance('element-template-view');
    const text = createTextNode('move');

    root.appendChild(text);

    text.__slotIndex = 1;
    root.insertBefore(text, null);

    expect(root.childSlots[0]).toBeUndefined();
    expect(root.childSlots[1]).toEqual([text]);
    expect(root.firstChild).toBe(text);
  });

  it('should detach a moved child from the old parent slot shadow state', () => {
    const rootA = new BackgroundElementTemplateInstance('element-template-view');
    const rootB = new BackgroundElementTemplateInstance('element-template-view');
    const text = createTextNode('move');

    rootA.appendChild(text);

    rootB.insertBefore(text, null);

    expect(rootA.childSlots).toEqual([]);
    expect(rootB.firstChild).toBe(text);
  });

  it('should append to childSlots', () => {
    const root = new BackgroundElementTemplateInstance('element-template-view');
    const view = new BackgroundElementTemplateInstance('view');
    root.appendChild(view);

    expect(root.childSlots[0]).toEqual([view]);
  });

  it('should append to childSlots with custom slot index', () => {
    const root = new BackgroundElementTemplateInstance('element-template-view');
    const text = createTextNode('Hello');
    text.__slotIndex = 1;
    root.appendChild(text);

    expect(root.childSlots[0]).toBeUndefined();
    expect(root.childSlots[1]).toEqual([text]);
  });
});
