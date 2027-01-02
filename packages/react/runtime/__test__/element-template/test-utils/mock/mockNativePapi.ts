// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { afterEach, vi, type MockedFunction } from 'vitest';

import { installElementTemplatePolyfill } from '@lynx-js/element-template-runtime';
import { initElementTree } from '@lynx-js/testing-environment';
import type { LynxElement } from '@lynx-js/testing-environment';

import { trackHandle } from './mockNativePapi/identity.js';
import { clearTemplates, templateRepo } from '../debug/registry.js';

type TemplateHost = Pick<
  typeof globalThis,
  | '__CreateElementTemplate'
  | '__CreateTypedElementTemplate'
  | '__SetAttributeOfElementTemplate'
  | '__SetListItemInfoOfTemplate'
  | '__InsertNodeToElementTemplate'
  | '__RemoveNodeFromElementTemplate'
  | '__SerializeElementTemplate'
  | '__GetElementByAttrSlot'
>;

const roots = new WeakMap<ElementTemplateHandle, LynxElement>();
const templateIds = new WeakMap<Node, string>();
const snapshotSlots = new WeakMap<Node, (element: RenderedElement) => void>();
const eventHandlers = new WeakMap<EventListenerOrEventListenerObject, unknown>();

interface RenderedElement {
  tag: string;
  attributes: Record<string, unknown>;
  children: RenderedElement[];
  templateId?: string;
}

export function getRenderedElement(handle: ElementTemplateHandle): LynxElement {
  const root = roots.get(handle);
  if (!root) throw new Error('No rendered element for this template handle');
  return root;
}

interface CompiledElement {
  kind: 'element';
  children?: (CompiledElement | { kind: 'childSlot'; elementSlotIndex: number })[];
}

// Fixture snapshots display slot boundaries, including empty slots. Read the
// contents in DOM order and use the logical tree only for the slot lengths.
function groupSlots(
  element: RenderedElement,
  definition: CompiledElement,
  slots: ReturnType<typeof __SerializeElementTemplate>['childSlots'],
): void {
  if (!definition.children?.length) return;
  const children = element.children;
  let cursor = 0;
  element.children = definition.children.map(child => {
    if (child.kind === 'childSlot') {
      const index = child.elementSlotIndex;
      const start = cursor;
      cursor += slots?.[index]?.length ?? 0;
      return { tag: 'slot', attributes: { 'slot-id': index }, children: children.slice(start, cursor) };
    }
    const nested = children[cursor++]!;
    groupSlots(nested, child, slots);
    return nested;
  });
  if (cursor !== children.length) throw new Error('Rendered children do not match the template slots');
}

function describeElement(node: Node, includeChildren = true): RenderedElement {
  const element = node as LynxElement;
  const raw = element.nodeType === 3;
  const tag = raw ? 'raw-text' : element.localName;
  const attributes: Record<string, unknown> = raw
    ? { text: element.textContent }
    : Object.fromEntries(Array.from(element.attributes, attr => [attr.name, attr.value]));
  for (const [key, listener] of Object.entries(element.eventMap ?? {})) {
    const [type, name] = key.split(':');
    attributes[type!.replace(/Event$/, '') + name] = eventHandlers.get(listener);
  }
  const children = Array.from(element.childNodes);
  if (element.cssId) attributes['css-id'] = Number(element.cssId.split(':').at(-1));
  // Setting the text attribute in Element PAPI creates an untracked DOM text
  // node, unlike __CreateRawText which assigns the node its own UI sign.
  if (tag === 'text' && children[0]?.nodeType === 3 && (children[0] as LynxElement).$$uiSign == null) {
    attributes['text'] = children.shift()!.textContent;
  }
  const templateId = templateIds.get(node);
  const rendered = {
    tag,
    attributes,
    children: includeChildren ? children.map(child => describeElement(child)) : [],
    ...(templateId ? { templateId } : {}),
  };
  if (includeChildren) snapshotSlots.get(node)?.(rendered);
  return rendered;
}

function snapshotTree(handle: ElementTemplateHandle): RenderedElement {
  return describeElement(getRenderedElement(handle));
}

function formatNode(handle: ElementTemplateHandle): string {
  return '<' + templateIds.get(roots.get(handle)!) + ' />';
}

export interface MockNativePapi {
  nativeLog: any[];
  mockCreateCompiledElementTemplate: MockedFunction<typeof __CreateElementTemplate>;
  mockCreateTypedElementTemplate: MockedFunction<typeof __CreateTypedElementTemplate>;
  mockSetAttribute: MockedFunction<typeof __SetAttribute>;
  mockSetElementTemplateAttributeSlot: MockedFunction<typeof __SetAttributeOfElementTemplate>;
  mockInsertElementTemplateNodeIntoSlot: MockedFunction<typeof __InsertNodeToElementTemplate>;
  mockRemoveElementTemplateNodeFromSlot: MockedFunction<typeof __RemoveNodeFromElementTemplate>;
  mockFlushElementTree: MockedFunction<typeof __FlushElementTree>;
  cleanup: () => void;
}

export interface InstallMockNativePapiOptions {
  clearTemplatesOnCleanup?: boolean;
}

export let lastMock: MockNativePapi | undefined;
let isCleanupRegistered = false;

export function installMockNativePapi(
  options: InstallMockNativePapiOptions = {},
): MockNativePapi {
  const { clearTemplatesOnCleanup = false } = options;
  const nativeLog: any[] = [];

  vi.stubGlobal('lynxTestingEnv', { env: { window } });
  const tree = initElementTree();
  installElementTemplatePolyfill(templateRepo, tree);
  const host = tree as typeof tree & TemplateHost;

  // The first element allocated by a create call is its physical root. Observe
  // Element PAPI to expose the rendered output to fixture assertions.
  let first: LynxElement | undefined;
  const countElement = tree.countElement.bind(tree);
  tree.countElement = (element, parentId) => {
    countElement(element, parentId);
    first ??= element;
  };
  // The DOM stores the listener, while JSX snapshots show the Lynx handler.
  const addEvent = tree.__AddEvent.bind(tree);
  tree.__AddEvent = (element, type, name, handler) => {
    addEvent(element, type, name, handler);
    const listener = element.eventMap?.[type + ':' + name];
    if (listener) eventHandlers.set(listener, handler);
  };

  // Resolve serialized slots without depending on the runtime registry under test.
  const handlesByUid = new Map<number, ElementTemplateHandle>();
  // Hydration omits callbacks. Retain list inputs for worklet assertions.
  const listInputs = new WeakMap<ElementTemplateHandle, Record<string, unknown> | null>();

  function recordRoot(
    name: string,
    handle: ElementTemplateHandle,
    uid: number,
    typedAttributes?: Record<string, unknown> | null,
  ): ElementTemplateHandle {
    if (!first) throw new Error('No element created for ' + name);
    handlesByUid.set(uid, handle);
    if (name === 'list') listInputs.set(handle, typedAttributes ?? null);
    roots.set(handle, first);
    templateIds.set(first, name);
    // Existing fixtures inspect handles directly. Project the rendered tree
    // and logical slots on demand without maintaining a second tree.
    const root = first;
    const serialized = () => host.__SerializeElementTemplate(handle);
    const attributes = () => {
      const attrs = describeElement(root, false).attributes;
      if (name === 'list') {
        const callbacks = listInputs.get(handle);
        for (const key of ['component-at-index', 'enqueue-component', 'component-at-indexes']) {
          if (callbacks?.[key] != null) attrs[key] = callbacks[key];
        }
      }
      return attrs;
    };
    Object.defineProperties(handle, {
      tag: { value: root.nodeType === 3 ? 'raw-text' : root.localName },
      type: { value: name },
      attributes: { get: attributes },
      children: { get: () => snapshotTree(handle).children },
      __handleId: { value: uid },
      __options: { get: () => serialized().options },
      __attributeSlots: { get: () => name === 'list' ? [listInputs.get(handle)] : serialized().attributeSlots },
      __childSlots: {
        get: () => serialized().childSlots?.map(group => group?.map(child => handlesByUid.get(child.uid))),
      },
    });
    return trackHandle(handle);
  }

  const mockCreateCompiledElementTemplate = vi.fn<typeof __CreateElementTemplate>(
    (key, url, attrs, children, uid, options) => {
      nativeLog.push([
        '__CreateElementTemplate',
        key,
        url,
        attrs,
        children?.map(slot => slot?.map(snapshotTree)) ?? children,
        uid,
        options,
      ]);
      first = undefined;
      const handle = recordRoot(key, host.__CreateElementTemplate(key, url, attrs, children, uid, options), uid);
      const definition = templateRepo[url == null ? key : url + ':' + key] as CompiledElement | undefined;
      if (definition?.children?.length) {
        snapshotSlots.set(getRenderedElement(handle), element => {
          groupSlots(element, definition, host.__SerializeElementTemplate(handle).childSlots);
        });
      }
      return handle;
    },
  );
  const mockCreateTypedElementTemplate = vi.fn<typeof __CreateTypedElementTemplate>(
    (type, attrs, children, uid, options) => {
      nativeLog.push([
        '__CreateTypedElementTemplate',
        type,
        attrs,
        children?.map(slot => slot?.map(snapshotTree)) ?? children,
        uid,
        options,
      ]);
      first = undefined;
      return recordRoot(type, host.__CreateTypedElementTemplate(type, attrs, children, uid, options), uid, attrs);
    },
  );
  const mockSetElementTemplateAttributeSlot = vi.fn<typeof __SetAttributeOfElementTemplate>((handle, index, value) => {
    nativeLog.push(['__SetAttributeOfElementTemplate', formatNode(handle), index, value]);
    host.__SetAttributeOfElementTemplate(handle, index, value);
    if (index === 0 && listInputs.has(handle)) listInputs.set(handle, value as Record<string, unknown> | null);
  });
  const mockSetListItemInfoOfTemplate = vi.fn<typeof __SetListItemInfoOfTemplate>((handle, info) => {
    nativeLog.push(['__SetListItemInfoOfTemplate', formatNode(handle), info]);
    host.__SetListItemInfoOfTemplate(handle, info);
  });
  const mockInsertElementTemplateNodeIntoSlot = vi.fn<typeof __InsertNodeToElementTemplate>(
    (handle, index, child, before) => {
      nativeLog.push([
        '__InsertNodeToElementTemplate',
        formatNode(handle),
        index,
        formatNode(child),
        before == null ? null : formatNode(before),
      ]);
      host.__InsertNodeToElementTemplate(handle, index, child, before);
    },
  );
  const mockRemoveElementTemplateNodeFromSlot = vi.fn<typeof __RemoveNodeFromElementTemplate>(
    (handle, index, child) => {
      nativeLog.push(['__RemoveNodeFromElementTemplate', formatNode(handle), index, formatNode(child)]);
      host.__RemoveNodeFromElementTemplate(handle, index, child);
    },
  );
  const mockFlushElementTree = vi.fn((...args: Parameters<typeof __FlushElementTree>) => {
    nativeLog.push(['__FlushElementTree', String(args[0]), args[1]]);
    (host.__FlushElementTree as typeof __FlushElementTree)(...args);
  });
  const mockCreateJSObjectDestructionObserver = vi.fn(() => ({}));
  const mockReportError = vi.fn().mockImplementation((error: Error) => {
    const g = globalThis as unknown as { __LYNX_REPORT_ERROR_CALLS?: Error[] };
    g.__LYNX_REPORT_ERROR_CALLS ??= [];
    g.__LYNX_REPORT_ERROR_CALLS.push(error);
    nativeLog.push(['lynx.reportError', error]);
  });

  vi.stubGlobal('__CreateElementTemplate', mockCreateCompiledElementTemplate);
  vi.stubGlobal('__CreateTypedElementTemplate', mockCreateTypedElementTemplate);
  for (
    const key of [
      '__AddDataset',
      '__SetDataset',
      '__SetClasses',
      '__SetInlineStyles',
      '__SetID',
      '__GetElementUniqueID',
    ] as const
  ) {
    vi.stubGlobal(key, vi.fn(tree[key].bind(tree)));
  }
  // Worklet refs forward data-* to __SetAttribute. The testing environment
  // exposes dataset writes separately from ordinary attribute writes.
  vi.stubGlobal(
    '__SetAttribute',
    vi.fn((element: LynxElement, name: string, value: unknown) => {
      nativeLog.push(['__SetAttribute', '<' + element.localName + ' />', name, value]);
      if (name.startsWith('data-')) {
        if (value == null) {
          element.removeAttribute(name);
          return;
        }
        tree.__AddDataset(
          element,
          name.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase()),
          String(value),
        );
        return;
      }
      tree.__SetAttribute(element, name, value);
    }),
  );
  vi.stubGlobal('__SetAttributeOfElementTemplate', mockSetElementTemplateAttributeSlot);
  vi.stubGlobal('__SetListItemInfoOfTemplate', mockSetListItemInfoOfTemplate);
  vi.stubGlobal('__InsertNodeToElementTemplate', mockInsertElementTemplateNodeIntoSlot);
  vi.stubGlobal('__RemoveNodeFromElementTemplate', mockRemoveElementTemplateNodeFromSlot);
  vi.stubGlobal('__SerializeElementTemplate', vi.fn(host.__SerializeElementTemplate));
  vi.stubGlobal('__FlushElementTree', mockFlushElementTree);
  vi.stubGlobal('__GetElementByAttrSlot', vi.fn(host.__GetElementByAttrSlot));
  const currentLynx = (globalThis as unknown as { lynx?: any }).lynx;
  const baseLynx = (currentLynx && typeof currentLynx === 'object') ? currentLynx : {};
  const baseGetNativeApp = typeof baseLynx.getNativeApp === 'function'
    ? baseLynx.getNativeApp
    : undefined;
  Object.assign(baseLynx, {
    getNativeApp: () => ({
      ...baseGetNativeApp?.call(baseLynx),
      createJSObjectDestructionObserver: mockCreateJSObjectDestructionObserver,
    }),
    reportError: mockReportError,
  });

  const result: MockNativePapi = {
    nativeLog,
    mockCreateCompiledElementTemplate,
    mockCreateTypedElementTemplate,
    mockSetAttribute: vi.mocked(globalThis.__SetAttribute),
    mockSetElementTemplateAttributeSlot,
    mockInsertElementTemplateNodeIntoSlot,
    mockRemoveElementTemplateNodeFromSlot,
    mockFlushElementTree,
    cleanup: (): void => {
      const errorCalls = mockReportError.mock.calls;
      if (clearTemplatesOnCleanup) {
        clearTemplates();
      }

      if (errorCalls.length > 0) {
        throw new Error(
          `lynx.reportError was called ${errorCalls.length} times:\n`
            + errorCalls
              .map((call: any[]) =>
                call
                  .map((arg) =>
                    arg instanceof Error
                      ? (arg.stack ?? arg.message)
                      : JSON.stringify(arg)
                  )
                  .join(' ')
              )
              .join('\n'),
        );
      }
    },
  };

  lastMock = result;
  if (!isCleanupRegistered) {
    isCleanupRegistered = true;
    afterEach(() => {
      lastMock?.cleanup();
    });
  }

  return result;
}
