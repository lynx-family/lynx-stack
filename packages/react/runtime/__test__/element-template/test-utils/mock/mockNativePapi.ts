// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { afterEach, vi } from 'vitest';

import { installElementTemplatePolyfill } from '@lynx-js/element-template-polyfill';
import { initElementTree } from '@lynx-js/testing-environment';
import type { LynxElement } from '@lynx-js/testing-environment';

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

function describeElement(node: Node): RenderedElement {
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
  return {
    tag,
    attributes,
    children: children.map(child => describeElement(child)),
    ...(templateId ? { templateId } : {}),
  };
}

export function renderedTree(handle: ElementTemplateHandle): RenderedElement {
  return describeElement(getRenderedElement(handle));
}

function formatNode(handle: ElementTemplateHandle): string {
  return '<' + templateIds.get(roots.get(handle)!) + ' />';
}

export interface MockNativePapi {
  nativeLog: any[];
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
  // Element PAPI without adding test fields to the opaque template handles.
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

  function recordRoot(name: string, handle: ElementTemplateHandle): ElementTemplateHandle {
    if (!first) throw new Error('No element created for ' + name);
    roots.set(handle, first);
    templateIds.set(first, name);
    return handle;
  }

  const mockCreateCompiledElementTemplate = vi.fn<typeof __CreateElementTemplate>(
    (key, url, attrs, children, uid, options) => {
      nativeLog.push([
        '__CreateElementTemplate',
        key,
        url,
        attrs,
        children?.map(slot => slot?.map(renderedTree)) ?? children,
        uid,
        options,
      ]);
      first = undefined;
      return recordRoot(key, host.__CreateElementTemplate(key, url, attrs, children, uid, options));
    },
  );
  const mockCreateTypedElementTemplate = vi.fn<typeof __CreateTypedElementTemplate>(
    (type, attrs, children, uid, options) => {
      nativeLog.push([
        '__CreateTypedElementTemplate',
        type,
        attrs,
        children?.map(slot => slot?.map(renderedTree)) ?? children,
        uid,
        options,
      ]);
      first = undefined;
      return recordRoot(type, host.__CreateTypedElementTemplate(type, attrs, children, uid, options));
    },
  );
  const mockSetElementTemplateAttributeSlot = vi.fn<typeof __SetAttributeOfElementTemplate>((handle, index, value) => {
    nativeLog.push(['__SetAttributeOfElementTemplate', formatNode(handle), index, value]);
    host.__SetAttributeOfElementTemplate(handle, index, value);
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
      '__SetAttribute',
      '__SetClasses',
      '__SetInlineStyles',
      '__SetID',
      '__GetElementUniqueID',
    ] as const
  ) {
    vi.stubGlobal(key, vi.fn(tree[key].bind(tree)));
  }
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
