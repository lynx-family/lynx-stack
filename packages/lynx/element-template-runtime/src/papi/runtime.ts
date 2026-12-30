// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { applyAttributes, resolveAttributes } from './attributes.js';
import type { Descriptor } from './attributes.js';
import { List } from './list.js';
import type { Attributes, Element, ElementPAPI } from './types.js';

interface Definition {
  kind: 'element';
  type: string;
  attributesArray?: Descriptor[];
  children?: (Definition | {
    kind: 'childSlot';
    type: 'slot';
    elementSlotIndex: number;
  })[];
}

interface Binding {
  element: Element;
  descriptors: Descriptor[];
  values: Attributes;
}

interface Slot {
  owner: Instance;
  // A compiled template can receive logical children without a mount point.
  container?: Element;
  children: Instance[];
  // Adjacent empty slots must still precede the next static sibling.
  next?: Slot;
  anchor?: Element;
}

interface Instance {
  root: Element;
  rawText?: boolean;
  uid: number;
  tag?: string;
  templateKey?: string;
  bundleUrl?: string;
  options: Attributes | null;
  slots: Slot[];
  // Keep explicit slot arrays sparse. Typed hosts can omit child slots.
  childSlots: (Instance[] | null)[] | null;
  parent: Slot | null;
  values: unknown[];
  bindings: Binding[];
  list?: List<Instance>;
}

type Children = (Element[] | null | undefined)[] | null | undefined;
type Options = Attributes | null | undefined;

export interface TemplateAPI {
  __CreateElementTemplate(
    key: string,
    bundle: string | null | undefined,
    values: unknown[] | null | undefined,
    children: Children,
    uid: number,
    options?: Options,
  ): Element;
  __CreateTypedElementTemplate(
    tag: string,
    attributes: Options,
    children: Children,
    uid: number,
    options?: Options,
  ): Element;
  __SetAttributeOfElementTemplate(
    handle: Element,
    index: number,
    value: unknown,
  ): void;
  __SetListItemInfoOfTemplate(handle: Element, info: Options): void;
  __GetElementByAttrSlot(handle: Element, index: number): Element | null;
  __InsertNodeToElementTemplate(
    parent: Element,
    index: number,
    child: Element,
    before?: Element | null,
  ): void;
  __RemoveNodeFromElementTemplate(
    parent: Element,
    index: number,
    child: Element,
  ): void;
  __SerializeElementTemplate(handle: Element): Attributes;
}

// Include refs and handles created by another installation in the same realm.
const owned = new WeakSet<Element>();

const rawText: Definition = {
  kind: 'element',
  type: 'raw-text',
  attributesArray: [{ kind: 'slot', key: 'text', attrSlotIndex: 0 }],
};

function serialize(node: Instance): Attributes {
  const identity = node.tag
    ? { tag: node.tag, attributes: node.values[0] }
    : {
      templateKey: node.templateKey,
      ...(node.bundleUrl ? { bundleUrl: node.bundleUrl } : {}),
      attributeSlots: node.values.slice(),
    };
  return {
    ...identity,
    uid: node.uid,
    ...(node.options == null ? {} : { options: node.options }),
    childSlots:
      node.childSlots?.map(group =>
        group?.map(child => serialize(child)) ?? null
      )
        ?? null,
  };
}

function afterSlot(slot: Slot): Element | undefined {
  while (slot.next) {
    slot = slot.next;
    if (slot.children.length > 0) return slot.children[0]!.root;
  }
  return slot.anchor;
}

function getOrCreateSlot(node: Instance, index: number): Slot {
  // Only array indices survive serialization. Typed hosts support slot 0 only.
  if (
    !Number.isInteger(index) || index < 0 || index >= 0xffffffff
    || (node.tag && index !== 0)
  ) {
    throw new Error('Unknown child slot ' + index);
  }
  return node.slots[index] ??= { owner: node, children: [] };
}

function setPlatformInfo(
  api: ElementPAPI,
  node: Instance,
  info: Options,
): void {
  const old = node.options?.['__listItemPlatformInfo'] as
    | Attributes
    | undefined;
  node.options = { ...node.options, __listItemPlatformInfo: info };
  // Raw text participates in the logical tree but has no element attributes.
  if (node.rawText) return;
  const values = { ...old, ...info };
  for (const key of Object.keys(values)) {
    if (key !== 'reuse-identifier' && key !== 'recyclable') {
      // Platform fields also apply to the underlying list-item element.
      api.__SetAttribute(node.root, key, info?.[key] ?? null);
    }
  }
}

export function createRuntime(
  templates: Readonly<Attributes>,
  api: ElementPAPI,
): TemplateAPI & Partial<ElementPAPI> {
  let pageId = 0;
  const handles = new WeakMap<Element, Instance>();
  const pending = new Set<List<Instance>>();
  // Keep original tree mutations private. Public mutations reject both ET
  // handles and elements exposed through a main-thread ref.
  const append = api.__AppendElement.bind(api);
  const insertBefore = api.__InsertElementBefore.bind(api);
  const detach = api.__RemoveElement.bind(api);
  const flush = api.__FlushElementTree.bind(api);
  function guard<Args extends (Element | null | undefined)[], Result>(
    mutate: (...args: Args) => Result,
  ): (...args: Args) => Result {
    return (...args) => {
      // Check the entire batch before letting the host change any nodes.
      for (const arg of args) {
        if (
          Array.isArray(arg)
            ? arg.some((child: Element) => owned.has(child))
            : arg && owned.has(arg)
        ) {
          throw new Error('Cannot mix elements and Element Templates');
        }
      }
      return mutate(...args);
    };
  }

  const overrides: Partial<ElementPAPI> = {
    __AppendElement: guard(append),
    __InsertElementBefore: guard(insertBefore),
    __RemoveElement: guard(detach),
  };
  if (api.__ReplaceElement) {
    overrides.__ReplaceElement = guard(api.__ReplaceElement.bind(api));
  }
  if (api.__ReplaceElements) {
    overrides.__ReplaceElements = guard(api.__ReplaceElements.bind(api));
  }
  if (api.__SwapElement) {
    overrides.__SwapElement = guard(api.__SwapElement.bind(api));
  }

  function commitLists(): void {
    for (const list of pending) {
      pending.delete(list);
      list.commit();
    }
  }

  function instance(handle: Element): Instance {
    const node = handles.get(handle);
    if (!node) throw new Error('Expected an Element Template handle');
    return node;
  }

  function bind(
    node: Instance,
    element: Element,
    descriptors: Descriptor[],
    values = resolveAttributes(descriptors, node.values),
    previous: Attributes = {},
  ): void {
    const binding = { element, descriptors, values };
    for (const attr of descriptors) {
      if (attr.kind === 'static') continue;
      const index = attr.attrSlotIndex;
      if (!Number.isInteger(index) || index < 0 || node.bindings[index]) {
        throw new Error('Invalid attribute slot');
      }
      node.bindings[index] = binding;
    }
    if (node.bundleUrl && values['css-id'] === undefined) {
      api.__SetCSSId([element], 0, node.bundleUrl);
    }
    applyAttributes(api, element, previous, values, node.bundleUrl);
  }

  function build(node: Instance, definition: Definition): Element {
    if (
      definition.kind !== 'element' || typeof definition.type !== 'string'
      || definition.type === 'list' || definition.type === 'page'
    ) {
      throw new Error('Unsupported compiled element');
    }
    const descriptors = definition.attributesArray ?? [];
    const values = resolveAttributes(descriptors, node.values);
    const raw = definition.type === 'raw-text';
    const text = values['text'] ?? '';
    if (raw && typeof text !== 'string') {
      throw new Error('Expected raw text string');
    }
    const element = raw
      ? api.__CreateRawText(text as string)
      : api.__CreateElement(definition.type, pageId);
    owned.add(element);
    bind(node, element, descriptors, values, raw ? { text } : {});
    let previous: Slot | undefined;
    for (const child of definition.children ?? []) {
      if (child.kind === 'childSlot') {
        const index = child.elementSlotIndex;
        if (
          child.type !== 'slot' || !Number.isInteger(index) || index < 0
          || node.slots[index]
        ) throw new Error('Invalid child slot');
        const slot = { owner: node, container: element, children: [] };
        node.slots[index] = slot;
        if (previous) previous.next = slot;
        previous = slot;
      } else {
        const sibling = build(node, child);
        if (previous) previous.anchor = sibling;
        previous = undefined;
        append(element, sibling);
      }
    }
    return element;
  }

  function changeList(
    list: List<Instance>,
    child: Instance,
    structural: boolean,
  ): void {
    list.change(child, structural);
    pending.add(list);
  }

  function remove(slot: Slot, child: Instance): void {
    if (child.parent !== slot) throw new Error('Not a child of this slot');
    const list = slot.owner.list;
    if (list) changeList(list, child, true);
    else if (slot.container) detach(slot.container, child.root);
    slot.children.splice(slot.children.indexOf(child), 1);
    child.parent = null;
  }

  function insert(
    parentNode: Instance,
    index: number,
    child: Instance,
    before?: Instance,
  ): void {
    const slot = getOrCreateSlot(parentNode, index);
    if (before && before.parent !== slot) {
      throw new Error('Invalid reference in child slot');
    }
    if (child.tag === 'page' || child === before) {
      throw new Error('Invalid template child');
    }
    for (
      let parent: Instance | undefined = slot.owner;
      parent;
      parent = parent.parent?.owner
    ) {
      if (child === parent) throw new Error('Cyclic template tree');
    }
    if (child.parent) remove(child.parent, child);
    const list = slot.owner.list;
    if (list) {
      changeList(list, child, true);
    } else if (slot.container) {
      const anchor = before?.root ?? afterSlot(slot);
      if (anchor) insertBefore(slot.container, child.root, anchor);
      else append(slot.container, child.root);
    }
    slot.children.splice(
      before ? slot.children.indexOf(before) : slot.children.length,
      0,
      child,
    );
    child.parent = slot;
    parentNode.childSlots ??= [];
    parentNode.childSlots[index] = slot.children;
  }

  function initialSlots(children: Children): Instance['childSlots'] {
    // insert() links non-empty groups to their live slot after validation.
    return children?.map(group => group?.length === 0 ? [] : null) ?? null;
  }

  function validateChildren(
    children: Children,
    uid: number,
  ): [number, Instance][] {
    if (!Number.isInteger(uid)) {
      throw new Error('Expected integer template UID');
    }
    const seen = new Set<Instance>();
    const initial: [number, Instance][] = [];
    children?.forEach((group, index) => {
      for (const handle of group ?? []) {
        const child = instance(handle);
        if (seen.has(child) || child.tag === 'page') {
          throw new Error('Invalid initial template child');
        }
        seen.add(child);
        initial.push([index, child]);
      }
    });
    return initial;
  }

  function finish(node: Instance, initial: [number, Instance][]): Element {
    for (const [index] of initial) getOrCreateSlot(node, index);
    if (node.options && '__listItemPlatformInfo' in node.options) {
      setPlatformInfo(
        api,
        node,
        node.options['__listItemPlatformInfo'] as Attributes,
      );
    }
    for (const [index, child] of initial) insert(node, index, child);
    const handle = {};
    handles.set(handle, node);
    owned.add(handle);
    owned.add(node.root);
    return handle;
  }

  return {
    ...overrides,
    __FlushElementTree(...args) {
      commitLists();
      flush(...args);
    },
    __CreateElementTemplate(key, bundle, values, children, uid, options) {
      const initial = validateChildren(children, uid);
      const id = bundle == null ? key : bundle + ':' + key;
      const definition = Object.hasOwn(templates, id)
        ? templates[id] as Definition
        : (key === '_et_builtin_raw_text' ? rawText : undefined);
      if (!definition) throw new Error('Unknown Element Template ' + id);
      const node: Instance = {
        root: {},
        rawText: definition.type === 'raw-text',
        uid,
        templateKey: key,
        options: options ?? null,
        slots: [],
        childSlots: initialSlots(children),
        parent: null,
        bindings: [],
        values: values?.slice() ?? [],
      };
      if (bundle != null) node.bundleUrl = bundle;
      node.root = build(node, definition);
      // ReactLynx serializes an empty group for each declared child slot
      // when a compiled template is created without a child array.
      node.childSlots ??= node.slots.map(slot => slot.children);
      return finish(node, initial);
    },
    __CreateTypedElementTemplate(tag, attributes, children, uid, options) {
      if (typeof tag !== 'string' || !tag || tag === 'raw-text') {
        throw new Error('Unsupported typed element ' + tag);
      }
      const initial = validateChildren(children, uid);
      const list = tag === 'list'
        ? new List<Instance>(api, uid, pageId)
        : undefined;
      const root = list?.root ?? (tag === 'page'
        ? api.__CreatePage('0', 0)
        : api.__CreateElement(tag, pageId));
      if (tag === 'page') pageId = api.__GetElementUniqueID(root);
      const node: Instance = {
        root,
        uid,
        tag,
        parent: null,
        options: options ?? null,
        slots: [],
        childSlots: initialSlots(children),
        bindings: [],
        values: [
          list ? list.setAttributes(attributes ?? {}) : attributes ?? null,
        ],
      };
      if (list) node.list = list;
      node.slots.push({
        owner: node,
        container: root,
        children: list?.items ?? [],
      });
      bind(node, root, [{ kind: 'spread', attrSlotIndex: 0 }]);
      return finish(node, initial);
    },
    __SetAttributeOfElementTemplate(handle, index, value) {
      const node = instance(handle);
      const binding = node.bindings[index];
      if (!Number.isInteger(index) || !binding) {
        throw new Error('Unknown attribute slot ' + index);
      }
      node.values[index] = node.list
        ? node.list.setAttributes((value ?? {}) as Attributes)
        : value;
      const next = resolveAttributes(binding.descriptors, node.values);
      applyAttributes(
        api,
        binding.element,
        binding.values,
        next,
        node.bundleUrl,
      );
      binding.values = next;
    },
    __SetListItemInfoOfTemplate(handle, info) {
      const item = instance(handle);
      setPlatformInfo(api, item, info);
      if (item.parent?.owner.list) {
        changeList(item.parent.owner.list, item, false);
      }
    },
    __GetElementByAttrSlot(handle, index) {
      return instance(handle).bindings[index]?.element ?? null;
    },
    __InsertNodeToElementTemplate(parent, index, child, before) {
      insert(
        instance(parent),
        index,
        instance(child),
        before == null ? undefined : instance(before),
      );
    },
    __RemoveNodeFromElementTemplate(parent, index, child) {
      const slot = instance(parent).slots[index];
      if (!Number.isInteger(index) || !slot) {
        throw new Error('Unknown child slot ' + index);
      }
      remove(slot, instance(child));
    },
    __SerializeElementTemplate(handle) {
      const node = instance(handle);
      // The host implicitly flushes the first frame after ReactLynx serializes it.
      if (node.tag === 'page') commitLists();
      // Hydration crosses the thread boundary. Snapshot nested values and
      // discard functions while preserving sparse slot positions as null.
      return JSON.parse(JSON.stringify(serialize(node))) as Attributes;
    },
  };
}
