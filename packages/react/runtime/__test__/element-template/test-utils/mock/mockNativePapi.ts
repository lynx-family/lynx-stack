// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { afterEach, vi } from 'vitest';

import { trackHandle } from './mockNativePapi/identity.js';

import {
  formatNode,
  instantiateCompiledTemplate,
  isRecordForMock,
  insertNodeIntoTemplateInstance,
  removeNodeFromTemplateInstance,
  serializeTemplateInstance,
  setAttributeSlotOnTemplateInstance,
} from './mockNativePapi/templateTree.js';
import type { CompiledTemplateNode } from './mockNativePapi/templateTree.js';
import { clearTemplates, templateRepo } from '../debug/registry.js';

const isRecord = isRecordForMock;

export interface MockNativePapi {
  nativeLog: any[];
  mockCreateCompiledElementTemplate: any;
  mockCreateTypedElementTemplate: any;
  mockSetClasses: any;
  mockSetInlineStyles: any;
  mockSetID: any;
  mockAddDataset: any;
  mockSetDataset: any;
  mockSetAttribute: any;
  mockSerializeElementTemplate: any;
  mockSetElementTemplateAttributeSlot: any;
  mockSetListItemInfoOfTemplate: any;
  mockInsertElementTemplateNodeIntoSlot: any;
  mockRemoveElementTemplateNodeFromSlot: any;
  mockReportError: any;
  mockFlushElementTree: any;
  mockGetElementByAttrSlot: any;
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
  let nextElementId = 1;
  // context setup moved to installThreadContexts

  const attachMockNativeId = (node: unknown): void => {
    if (!isRecord(node)) {
      return;
    }

    Object.defineProperty(node, '__mockNativeId', {
      value: nextElementId,
      writable: true,
      configurable: true,
    });
    nextElementId += 1;
  };

  const getElementUniqueID = (node: unknown): number => {
    if (!isRecord(node) || typeof node['__mockNativeId'] !== 'number') {
      throw new Error('MockNativePapi: element does not have a native id.');
    }
    return node['__mockNativeId'];
  };

  const mockCreateCompiledElementTemplate = vi.fn().mockImplementation((
    templateKey: string,
    bundleUrl: string | null | undefined,
    attributeSlots: unknown[] | null | undefined,
    childSlots: Array<unknown[] | null | undefined> | null | undefined,
    handleId: number,
    options?: unknown,
  ) => {
    nativeLog.push([
      '__CreateElementTemplate',
      templateKey,
      bundleUrl,
      attributeSlots,
      childSlots,
      handleId,
      options,
    ]);

    const key = bundleUrl == null || templateKey === '_et_builtin_raw_text'
      ? templateKey
      : bundleUrl + ':' + templateKey;
    if (!Object.hasOwn(templateRepo, key)) {
      throw new Error(
        `ElementTemplate: Template '${key}' not found in registry. Please register it using __REGISTER_ELEMENT_TEMPLATES__ before rendering.`,
      );
    }

    const template = templateRepo[key];
    const element = instantiateCompiledTemplate(template, attributeSlots, childSlots);
    attachMockNativeId(element);
    element.templateId = templateKey;
    Object.defineProperty(element, '__compiledTemplate', {
      value: template,
      writable: true,
      configurable: true,
    });
    Object.defineProperty(element, '__attributeSlots', {
      value: attributeSlots ?? null,
      writable: true,
      configurable: true,
    });
    Object.defineProperty(element, '__options', {
      value: isRecord(options) ? options : null,
      writable: true,
      configurable: true,
    });
    if (typeof bundleUrl === 'string') {
      Object.defineProperty(element, '__bundleUrl', {
        value: bundleUrl,
        writable: true,
        configurable: true,
      });
    }
    Object.defineProperty(element, '__handleId', {
      value: handleId,
      writable: true,
      configurable: true,
    });
    return trackHandle(element);
  });

  const mockReportError = vi.fn().mockImplementation((error: Error) => {
    const g = globalThis as unknown as { __LYNX_REPORT_ERROR_CALLS?: Error[] };
    g.__LYNX_REPORT_ERROR_CALLS ??= [];
    g.__LYNX_REPORT_ERROR_CALLS.push(error);
    nativeLog.push(['lynx.reportError', error]);
  });

  const mockCreateTypedElementTemplate = vi.fn().mockImplementation((
    type: string,
    attributes: unknown,
    childSlots: Array<unknown[] | null | undefined> | null | undefined,
    handleId: number,
    options: unknown,
  ) => {
    nativeLog.push(['__CreateTypedElementTemplate', type, attributes, childSlots, handleId, options]);
    const element: CompiledTemplateNode = {
      tag: type,
      type,
      attributes: isRecord(attributes) ? { ...attributes } : {},
      children: [...(childSlots?.[0] ?? [])],
    };
    attachMockNativeId(element);
    Object.defineProperty(element, '__handleId', {
      value: handleId,
      writable: true,
      configurable: true,
    });
    Object.defineProperty(element, '__typedElementType', {
      value: type,
      writable: true,
      configurable: true,
    });
    Object.defineProperty(element, '__attributeSlots', {
      value: attributes == null ? null : [attributes],
      writable: true,
      configurable: true,
    });
    Object.defineProperty(element, '__childSlots', {
      value: childSlots ?? null,
      writable: true,
      configurable: true,
    });
    Object.defineProperty(element, '__options', {
      value: isRecord(options) ? options : null,
      writable: true,
      configurable: true,
    });
    return trackHandle(element);
  });

  const mockSerializeElementTemplate = vi.fn().mockImplementation((templateInstance: unknown) => {
    return serializeTemplateInstance(templateInstance);
  });

  const mockCreateJSObjectDestructionObserver = vi.fn().mockImplementation(() => ({}));
  const mockSetAttribute = vi.fn().mockImplementation((element: unknown, name: string, value: unknown) => {
    nativeLog.push(['__SetAttribute', formatNode(element), name, value]);
    if (!isRecord(element)) {
      return;
    }

    const attributes = element['attributes'];
    if (isRecord(attributes)) {
      if (value === undefined || value === null) {
        delete attributes[name];
        return;
      }
      attributes[name] = value;
      return;
    }

    if (value !== undefined && value !== null) {
      element['attributes'] = { [name]: value };
    }
  });

  const mockSetClasses = vi.fn().mockImplementation((element: unknown, value: unknown) => {
    nativeLog.push(['__SetClasses', formatNode(element), value]);
    if (!isRecord(element)) {
      return;
    }

    const attributes = element['attributes'];
    if (isRecord(attributes)) {
      attributes['class'] = value;
      return;
    }

    element['attributes'] = { class: value };
  });

  const mockSetInlineStyles = vi.fn().mockImplementation((element: unknown, value: unknown) => {
    nativeLog.push(['__SetInlineStyles', formatNode(element), value]);
    if (!isRecord(element)) {
      return;
    }

    const attributes = element['attributes'];
    if (isRecord(attributes)) {
      attributes['style'] = value;
      return;
    }

    element['attributes'] = { style: value };
  });

  const mockSetID = vi.fn().mockImplementation((element: unknown, value: unknown) => {
    nativeLog.push(['__SetID', formatNode(element), value]);
    if (!isRecord(element)) {
      return;
    }

    const attributes = element['attributes'];
    if (isRecord(attributes)) {
      if (value === undefined || value === null) {
        delete attributes['id'];
        return;
      }
      attributes['id'] = value;
      return;
    }

    if (value !== undefined && value !== null) {
      element['attributes'] = { id: value };
    }
  });

  const mockAddDataset = vi.fn().mockImplementation((element: unknown, key: string, value: unknown) => {
    nativeLog.push(['__AddDataset', formatNode(element), key, value]);
    if (!isRecord(element)) {
      return;
    }

    const datasetKey = `data-${key}`;
    const attributes = element['attributes'];
    if (isRecord(attributes)) {
      attributes[datasetKey] = value;
      return;
    }

    element['attributes'] = { [datasetKey]: value };
  });

  const mockSetDataset = vi.fn().mockImplementation((element: unknown, value: unknown) => {
    nativeLog.push(['__SetDataset', formatNode(element), value]);
    if (!isRecord(element)) {
      return;
    }

    const nextDataset = isRecord(value) ? value : {};
    const attributes = isRecord(element['attributes']) ? element['attributes'] : {};

    Object.keys(attributes)
      .filter((key) => key.startsWith('data-'))
      .forEach((key) => {
        delete attributes[key];
      });

    Object.entries(nextDataset).forEach(([key, datasetValue]) => {
      attributes[`data-${key}`] = datasetValue;
    });

    element['attributes'] = attributes;
  });

  const mockSetElementTemplateAttributeSlot = vi.fn().mockImplementation(
    (nativeRef: unknown, attrSlotIndex: number, value: unknown) => {
      nativeLog.push([
        '__SetAttributeOfElementTemplate',
        formatNode(nativeRef),
        attrSlotIndex,
        value,
      ]);
      if (isRecord(nativeRef)) {
        setAttributeSlotOnTemplateInstance(nativeRef as CompiledTemplateNode, attrSlotIndex, value);
      }
    },
  );

  const mockInsertElementTemplateNodeIntoSlot = vi.fn().mockImplementation(
    (nativeRef: unknown, childSlotIndex: number, node: unknown, referenceNode: unknown) => {
      nativeLog.push([
        '__InsertNodeToElementTemplate',
        formatNode(nativeRef),
        childSlotIndex,
        formatNode(node),
        referenceNode == null ? null : formatNode(referenceNode),
      ]);
      if (isRecord(nativeRef)) {
        insertNodeIntoTemplateInstance(
          nativeRef as CompiledTemplateNode,
          childSlotIndex,
          node,
          referenceNode,
        );
      }
    },
  );

  const mockSetListItemInfoOfTemplate = vi.fn().mockImplementation(
    (nativeRef: unknown, platformInfo: unknown) => {
      nativeLog.push(['__SetListItemInfoOfTemplate', formatNode(nativeRef), platformInfo]);
      if (isRecord(nativeRef)) {
        const options = isRecord(nativeRef['__options']) ? nativeRef['__options'] : {};
        nativeRef['__options'] = { ...options, __listItemPlatformInfo: platformInfo };
      }
    },
  );

  const mockRemoveElementTemplateNodeFromSlot = vi.fn().mockImplementation(
    (nativeRef: unknown, childSlotIndex: number, node: unknown) => {
      nativeLog.push([
        '__RemoveNodeFromElementTemplate',
        formatNode(nativeRef),
        childSlotIndex,
        formatNode(node),
      ]);
      if (isRecord(nativeRef)) {
        removeNodeFromTemplateInstance(nativeRef as CompiledTemplateNode, childSlotIndex, node);
      }
    },
  );

  const mockFlushElementTree = vi.fn().mockImplementation((element: unknown, flushOptions?: FlushOptions) => {
    nativeLog.push(['__FlushElementTree', formatNode(element), flushOptions]);
  });

  const rootTargets = new WeakMap<object, object>();
  const getOrCreateRootTarget = (targetHandle: CompiledTemplateNode): object => {
    let target = rootTargets.get(targetHandle);
    if (!target) {
      target = Object.create(targetHandle) as object;
      attachMockNativeId(target);
      rootTargets.set(targetHandle, target);
    }
    return target;
  };
  const mockGetElementByAttrSlot = vi.fn((handle: CompiledTemplateNode, slot: number) => {
    if (typeof handle.__typedElementType === 'string') {
      return slot === 0 ? getOrCreateRootTarget(handle) : null;
    }
    function findTarget(definition: unknown, element: unknown): object | null {
      if (!isRecord(definition) || !isRecord(element)) return null;
      const descriptors = definition['attributesArray'] as Array<{ kind: string; attrSlotIndex?: number }> | undefined;
      if (descriptors?.some(descriptor => descriptor.kind !== 'static' && descriptor.attrSlotIndex === slot)) {
        if (element !== handle) {
          if (typeof element['__mockNativeId'] !== 'number') attachMockNativeId(element);
          return element;
        }
        // Even a root target is an ElementRef distinct from the ET handle.
        return getOrCreateRootTarget(handle);
      }
      const definitions = definition['children'] as unknown[] | undefined;
      const elements = element['children'] as unknown[] | undefined;
      for (const [index, child] of (definitions ?? []).entries()) {
        const target = findTarget(child, elements?.[index]);
        if (target) return target;
      }
      return null;
    }
    return findTarget(handle.__compiledTemplate, handle);
  });

  vi.stubGlobal('__CreateElementTemplate', mockCreateCompiledElementTemplate);
  vi.stubGlobal('__CreateTypedElementTemplate', mockCreateTypedElementTemplate);
  vi.stubGlobal('__AddDataset', mockAddDataset);
  vi.stubGlobal('__SetDataset', mockSetDataset);
  vi.stubGlobal('__SetAttribute', mockSetAttribute);
  vi.stubGlobal('__SetClasses', mockSetClasses);
  vi.stubGlobal('__SetInlineStyles', mockSetInlineStyles);
  vi.stubGlobal('__SetID', mockSetID);
  vi.stubGlobal('__GetElementUniqueID', vi.fn().mockImplementation(getElementUniqueID));
  vi.stubGlobal('__SetAttributeOfElementTemplate', mockSetElementTemplateAttributeSlot);
  vi.stubGlobal('__SetListItemInfoOfTemplate', mockSetListItemInfoOfTemplate);
  vi.stubGlobal('__InsertNodeToElementTemplate', mockInsertElementTemplateNodeIntoSlot);
  vi.stubGlobal('__RemoveNodeFromElementTemplate', mockRemoveElementTemplateNodeFromSlot);
  vi.stubGlobal('__SerializeElementTemplate', mockSerializeElementTemplate);
  vi.stubGlobal('__FlushElementTree', mockFlushElementTree);
  vi.stubGlobal('__GetElementByAttrSlot', mockGetElementByAttrSlot);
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
    nativeLog: nativeLog,
    mockCreateCompiledElementTemplate: mockCreateCompiledElementTemplate,
    mockCreateTypedElementTemplate: mockCreateTypedElementTemplate,
    mockSetClasses: mockSetClasses,
    mockSetInlineStyles: mockSetInlineStyles,
    mockSetID: mockSetID,
    mockAddDataset: mockAddDataset,
    mockSetDataset: mockSetDataset,
    mockSetAttribute: mockSetAttribute,
    mockSerializeElementTemplate: mockSerializeElementTemplate,
    mockSetElementTemplateAttributeSlot: mockSetElementTemplateAttributeSlot,
    mockSetListItemInfoOfTemplate,
    mockInsertElementTemplateNodeIntoSlot: mockInsertElementTemplateNodeIntoSlot,
    mockRemoveElementTemplateNodeFromSlot: mockRemoveElementTemplateNodeFromSlot,
    mockReportError: mockReportError,
    mockFlushElementTree: mockFlushElementTree,
    mockGetElementByAttrSlot,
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
