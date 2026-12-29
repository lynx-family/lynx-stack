// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { Attributes, Element, ElementPAPI } from './types.js';

export interface Item {
  uid: number;
  root: Element;
  templateKey?: string;
  options?: Attributes | null;
}

function itemInfo(item: Item): Attributes {
  return {
    type: item.templateKey,
    ...item.options?.['__listItemPlatformInfo'] as Attributes,
  };
}

export class List<T extends Item> {
  readonly root: Element;
  readonly items: T[] = [];
  private committed: T[] = [];
  private moved = new Set<Item>();
  private updated = new Set<Item>();
  private callbacks: Attributes = {};

  constructor(private api: ElementPAPI, uid: number, pageId: number) {
    const mounted = new Map<number, number>();
    const notify = (name: string, itemUid: number) => {
      const callback = this.callbacks[name] as
        | ((listUid: number, itemUid: number) => void)
        | undefined;
      if (typeof callback === 'function') callback(uid, itemUid);
    };
    // A host can request cells after the next edit but before its flush.
    const mount = (item: T | undefined) => {
      if (!item) throw new Error('Invalid list index');
      const sign = api.__GetElementUniqueID(item.root);
      mounted.set(sign, item.uid);
      notify('component-at-index', item.uid);
      return sign;
    };
    this.root = api.__CreateList(
      pageId,
      (_, listID, index, operationID) => {
        const item = this.committed[index]!;
        const elementID = mount(item);
        api.__FlushElementTree(item.root, {
          triggerLayout: true,
          operationID,
          elementID,
          listID,
        });
        return elementID;
      },
      (_, _listID, sign) => {
        const itemUid = mounted.get(sign);
        if (itemUid !== undefined) {
          mounted.delete(sign);
          notify('enqueue-component', itemUid);
        }
      },
      {},
      (list, listID, indexes, operationIDs, _reuse, asyncFlush) => {
        const items = this.committed;
        const elementIDs = indexes.map(index => {
          const item = items[index]!;
          const sign = mount(item);
          if (asyncFlush) {
            api.__FlushElementTree(item.root, { asyncFlush });
          }
          return sign;
        });
        api.__FlushElementTree(list, {
          triggerLayout: true,
          operationIDs,
          elementIDs,
          listID,
        });
      },
    );
  }

  setAttributes(attributes: Attributes): Attributes {
    const {
      'component-at-index': mount,
      'enqueue-component': recycle,
      ...values
    } = attributes;
    this.callbacks = {
      'component-at-index': mount,
      'enqueue-component': recycle,
    };
    return values;
  }

  change(item: Item, structural: boolean): void {
    (structural ? this.moved : this.updated).add(item);
  }

  // Element PAPI expects one update-list-info per flush. Removals index
  // the previously submitted array, insertions index the final array.
  commit(): void {
    const removeAction: number[] = [];
    const insertAction: Attributes[] = [];
    const updateAction: Attributes[] = [];
    this.committed.forEach((item, position) => {
      if (this.moved.has(item)) removeAction.push(position);
    });
    this.items.forEach((item, position) => {
      if (this.moved.has(item)) {
        insertAction.push({ ...itemInfo(item), position });
      } else if (this.updated.has(item)) {
        updateAction.push({
          ...itemInfo(item),
          from: position,
          to: position,
          flush: false,
        });
      }
    });
    this.committed = this.items.slice();
    this.moved.clear();
    this.updated.clear();
    this.api.__SetAttribute(this.root, 'update-list-info', {
      insertAction,
      removeAction,
      updateAction,
    });
  }
}
