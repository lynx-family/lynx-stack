/*
 * Copyright 2025 The Lynx Authors. All rights reserved.
 * Licensed under the Apache License Version 2.0 that can be found in the
 * LICENSE file in the root directory of this source tree.
 */

import { MainThreadServerContext, StyleSheetResource } from '../wasm.js';

import {
  HTML_TAG_TO_LYNX_TAG_MAP,
  LYNX_TAG_TO_HTML_TAG_MAP,
  uniqueIdSymbol,
  lynxDefaultDisplayLinearAttribute,
  lynxDefaultOverflowVisibleAttribute,
  lynxEnableCSSInheritanceAttribute,
  lynxEntryNameAttribute,
  lynxUniqueIdAttribute,
} from '../../constants.js';
import type {
  AddClassPAPI,
  AddDatasetPAPI,
  AddInlineStylePAPI,
  AppendElementPAPI,
  Cloneable,
  CreateComponentPAPI,
  CreateElementPAPI,
  CreateFramePAPI,
  CreateImagePAPI,
  CreateListPAPI,
  CreatePagePAPI,
  CreateRawTextPAPI,
  CreateScrollViewPAPI,
  CreateTextPAPI,
  CreateViewPAPI,
  CreateWrapperElementPAPI,
  DecoratedHTMLElement,
  ElementPAPIs,
  GetAttributeNamesPAPI,
  GetAttributesPAPI,
  GetClassesPAPI,
  GetIDPAPI,
  GetTagPAPI,
  SetAttributePAPI,
  SetAttributePAPIUpdateListInfo,
  SetCSSIdPAPI,
  SetClassesPAPI,
  SetIDPAPI,
  SetInlineStylesPAPI,
  UpdateListInfoAttributeValue,
} from '../../types/index.js';
import {
  __AddConfig,
  __AddEvent,
  __AddEventListener,
  __ElementIsEqual,
  __FirstElement,
  __GetChildren,
  __GetComponentID,
  __GetConfig,
  __GetDataByKey,
  __GetDataset,
  __GetElementConfig,
  __GetElementUniqueID,
  __GetEvent,
  __GetEvents,
  __GetParent,
  __GetTemplateParts,
  __InsertElementBefore,
  __LastElement,
  __MarkPartElement,
  __MarkTemplateElement,
  __NextElement,
  __RemoveElement,
  __RemoveEventListener,
  __RemoveEventListeners,
  __ReplaceElement,
  __ReplaceElements,
  __SetConfig,
  __SetDataset,
  __SetEvents,
  __SwapElement,
  __UpdateComponentID,
  __UpdateComponentInfo,
  __UpdateListCallbacks,
  getUniqueId,
  type ServerElement,
} from './pureElementAPIs.js';
import type {
  GetParentPAPI,
  InsertElementBeforePAPI,
  RemoveElementPAPI,
  ReplaceElementPAPI,
  ReplaceElementsPAPI,
} from '../../types/IElementPAPI.js';

export type SSRBinding = {
  ssrResult: string;
};

export function createElementAPI(
  mtsBinding: SSRBinding,
  styleInfo: Uint8Array | undefined,
  viewAttributes: string,
  config: {
    enableCSSSelector: boolean;
    defaultOverflowVisible: boolean;
    defaultDisplayLinear: boolean;
    enableCSSInheritance?: boolean;
    transformVW: boolean;
    transformVH: boolean;
    transformREM: boolean;
    transformSP: boolean;
  },
): { globalThisAPIs: ElementPAPIs; wasmContext: MainThreadServerContext } {
  const wasmContext = new MainThreadServerContext(
    viewAttributes,
    config.enableCSSSelector,
    config.transformVW,
    config.transformVH,
    config.transformREM,
    config.transformSP,
  );
  if (styleInfo) {
    const resource = new StyleSheetResource(styleInfo, undefined);
    wasmContext.push_style_sheet(resource);
  }

  let pageElementId: number | undefined;
  let pageElement: ServerElement | undefined;

  function getAttribute(
    element: ServerElement,
    key: string,
  ): string | undefined {
    return wasmContext.get_attribute(element[uniqueIdSymbol], key) || undefined;
  }

  const __SetCSSId: SetCSSIdPAPI = (
    elements: HTMLElement[],
    cssId: number | null,
    entryName?: string,
  ) => {
    const uniqueIds = elements.map(
      (element) => (element as ServerElement)[uniqueIdSymbol],
    );
    wasmContext.set_css_id(new Uint32Array(uniqueIds), cssId ?? 0, entryName);
  };

  const __SetClasses: SetClassesPAPI = (
    element: HTMLElement,
    classname: string | null,
  ) => {
    const el = element as ServerElement;
    if (classname) {
      wasmContext.set_attribute(el[uniqueIdSymbol], 'class', classname);
    } else {
      wasmContext.remove_attribute(el[uniqueIdSymbol], 'class');
    }
  };

  const __AddClass: AddClassPAPI = (
    element: HTMLElement,
    className: string,
  ) => {
    const el = element as ServerElement;
    wasmContext.add_class(el[uniqueIdSymbol], className);
  };

  return {
    globalThisAPIs: {
      // Pure/Throwing Methods
      __GetID: ((element: HTMLElement) => {
        return getAttribute(element as ServerElement, 'id') ?? null;
      }) as GetIDPAPI,
      __GetTag: ((element: HTMLElement) => {
        const el = element as ServerElement;
        const tag = wasmContext.get_tag(el[uniqueIdSymbol]) ?? '';
        return HTML_TAG_TO_LYNX_TAG_MAP[tag] ?? tag;
      }) as GetTagPAPI,
      __GetAttributes: ((element: HTMLElement) => {
        const el = element as ServerElement;
        return wasmContext.get_attributes(el[uniqueIdSymbol]);
      }) as GetAttributesPAPI,
      __GetAttributeNames: ((element: HTMLElement) => {
        const el = element as ServerElement;
        return Object.keys(wasmContext.get_attributes(el[uniqueIdSymbol]));
      }) as GetAttributeNamesPAPI,
      __GetAttributeByName: (element: unknown, name: string) => {
        return getAttribute(element as ServerElement, name) ?? null;
      },
      // There is no layout nor cascade resolution during SSR.
      __GetComputedStyleByKey: () => '',
      __GetClasses: ((element: HTMLElement) => {
        const cls = getAttribute(element as ServerElement, 'class');
        if (!cls) return [];
        return cls.split(/\s+/).filter((c) => c.length > 0);
      }) as GetClassesPAPI,
      __GetParent: ((element: HTMLElement) => {
        const id = getUniqueId(element);
        const parentId = wasmContext.get_parent(id);
        if (parentId !== undefined) {
          return { [uniqueIdSymbol]: parentId } as unknown as HTMLElement;
        }
        return null;
      }) as GetParentPAPI,
      __GetChildren,
      __AddEvent,
      __AddEventListener,
      __RemoveEventListener,
      __RemoveEventListeners,
      __GetEvent,
      __GetEvents,
      __SetEvents,
      __UpdateListCallbacks,
      __GetConfig,
      __SetConfig,
      __GetElementConfig,
      __GetComponentID,
      __GetDataset,
      __SetDataset,
      __AddDataset: ((
        element: HTMLElement,
        key: string,
        value: Cloneable,
      ) => {
        const el = element as ServerElement;
        if (value) {
          wasmContext.set_attribute(
            el[uniqueIdSymbol],
            `data-${key}`,
            typeof value === 'object'
              ? JSON.stringify(value)
              : value.toString(),
          );
        } else {
          wasmContext.remove_attribute(el[uniqueIdSymbol], `data-${key}`);
        }
      }) as AddDatasetPAPI,
      __GetDataByKey,
      __ElementIsEqual,
      __GetElementUniqueID,
      __FirstElement,
      __LastElement,
      __NextElement,
      __RemoveElement: ((parent: HTMLElement, child: HTMLElement) => {
        const parentId = getUniqueId(parent);
        const childId = getUniqueId(child);
        wasmContext.remove_child(parentId, childId);
      }) as RemoveElementPAPI,
      __ReplaceElement: ((newElement: HTMLElement, oldElement: HTMLElement) => {
        const newId = getUniqueId(newElement);
        const oldId = getUniqueId(oldElement);
        wasmContext.replace_element(newId, oldId);
      }) as ReplaceElementPAPI,
      __SwapElement,

      __SetCSSId,
      __SetClasses: config.enableCSSSelector
        ? __SetClasses
        : ((element, classname) => {
          __SetClasses(element, classname);
          const el = element as ServerElement;
          wasmContext.update_css_og_style(
            el[uniqueIdSymbol],
            getAttribute(el, lynxEntryNameAttribute),
          );
        }),
      __AddClass: config.enableCSSSelector
        ? __AddClass
        : ((element, className) => {
          __AddClass(element, className);
          const el = element as ServerElement;
          wasmContext.update_css_og_style(
            el[uniqueIdSymbol],
            getAttribute(el, lynxEntryNameAttribute),
          );
        }),

      __AddConfig,
      __UpdateComponentInfo,
      __UpdateComponentID,
      __MarkTemplateElement,
      __MarkPartElement,
      __GetTemplateParts,
      __GetPageElement: () =>
        pageElement as unknown as DecoratedHTMLElement | undefined,
      __InsertElementBefore: ((
        parent: HTMLElement,
        child: HTMLElement,
        ref: HTMLElement | null | undefined,
      ) => {
        const parentId = getUniqueId(parent);
        const childId = getUniqueId(child);
        const refId = ref ? getUniqueId(ref) : undefined;
        wasmContext.insert_before(parentId, childId, refId);
      }) as InsertElementBeforePAPI,
      __ReplaceElements: ((
        parent: HTMLElement,
        newChildren: HTMLElement[] | HTMLElement,
        oldChildren: HTMLElement[] | HTMLElement | null | undefined,
      ) => {
        const parentId = getUniqueId(parent);
        const newArr = Array.isArray(newChildren) ? newChildren : [newChildren];
        const newIds = new Uint32Array(newArr.map(getUniqueId));

        const oldArr = oldChildren
          ? (Array.isArray(oldChildren) ? oldChildren : [oldChildren])
          : [];
        const oldIds = new Uint32Array(oldArr.map(getUniqueId));

        wasmContext.replace_elements(parentId, newIds, oldIds);
      }) as ReplaceElementsPAPI,

      // Context-Dependent Methods
      __CreateView: ((parentComponentUniqueId: number) => {
        const id = wasmContext.create_element(
          'x-view',
          parentComponentUniqueId,
        );
        return { [uniqueIdSymbol]: id } as unknown as DecoratedHTMLElement;
      }) as CreateViewPAPI,
      __CreateText: ((parentComponentUniqueId: number) => {
        const id = wasmContext.create_element(
          'x-text',
          parentComponentUniqueId,
        );
        return { [uniqueIdSymbol]: id } as unknown as DecoratedHTMLElement;
      }) as CreateTextPAPI,
      __CreateImage: ((parentComponentUniqueId: number) => {
        const id = wasmContext.create_element(
          'x-image',
          parentComponentUniqueId,
        );
        return { [uniqueIdSymbol]: id } as unknown as DecoratedHTMLElement;
      }) as CreateImagePAPI,
      __CreateFrame: ((parentComponentUniqueId: number) => {
        const htmlTag = LYNX_TAG_TO_HTML_TAG_MAP['frame']!;
        const id = wasmContext.create_element(htmlTag, parentComponentUniqueId);
        const el = { [uniqueIdSymbol]: id };
        if (!config.enableCSSSelector) {
          wasmContext.set_attribute(id, lynxUniqueIdAttribute, id.toString());
        }
        return el as unknown as DecoratedHTMLElement;
      }) as CreateFramePAPI,
      __CreateRawText: ((text: string) => {
        const id = wasmContext.create_element('raw-text');
        wasmContext.set_attribute(id, 'text', text);
        return { [uniqueIdSymbol]: id } as unknown as DecoratedHTMLElement;
      }) as CreateRawTextPAPI,
      __CreateScrollView: ((parentComponentUniqueId: number) => {
        const id = wasmContext.create_element(
          'scroll-view',
          parentComponentUniqueId,
        );
        return { [uniqueIdSymbol]: id } as unknown as DecoratedHTMLElement;
      }) as CreateScrollViewPAPI,
      __CreateElement: ((tagName: string, parentComponentUniqueId: number) => {
        const htmlTag = LYNX_TAG_TO_HTML_TAG_MAP[tagName] ?? tagName;
        const id = wasmContext.create_element(htmlTag, parentComponentUniqueId);
        const el = { [uniqueIdSymbol]: id };
        if (!config.enableCSSSelector) {
          wasmContext.set_attribute(id, lynxUniqueIdAttribute, id.toString());
        }
        return el as unknown as DecoratedHTMLElement;
      }) as CreateElementPAPI,
      __CreateComponent: ((
        parentComponentUniqueId: number,
        _componentID: string,
        componentCSSID: number,
        entryName: string,
        name: string,
      ) => {
        const id = wasmContext.create_element(
          'x-view',
          parentComponentUniqueId,
          componentCSSID,
          _componentID,
        ); // Component host
        const el = { [uniqueIdSymbol]: id } as ServerElement;
        if (!config.enableCSSSelector) {
          wasmContext.set_attribute(id, lynxUniqueIdAttribute, id.toString());
        }
        if (entryName && entryName !== '__Card__') {
          wasmContext.set_attribute(id, lynxEntryNameAttribute, entryName);
        }
        if (name) {
          wasmContext.set_attribute(id, 'name', name);
        }
        return el as unknown as DecoratedHTMLElement;
      }) as CreateComponentPAPI,
      __CreateWrapperElement: ((parentComponentUniqueId: number) => {
        const id = wasmContext.create_element(
          'lynx-wrapper',
          parentComponentUniqueId,
        );
        return { [uniqueIdSymbol]: id } as unknown as DecoratedHTMLElement;
      }) as CreateWrapperElementPAPI,
      __CreateList: ((parentComponentUniqueId: number) => {
        const id = wasmContext.create_element(
          'x-list',
          parentComponentUniqueId,
        );
        return { [uniqueIdSymbol]: id } as unknown as DecoratedHTMLElement;
      }) as CreateListPAPI,
      __CreatePage: ((_componentID: string, componentCSSID: number) => {
        if (pageElement) {
          return pageElement as unknown as DecoratedHTMLElement;
        }
        const id = wasmContext.create_element(
          'div',
          0,
          componentCSSID,
          _componentID,
        );
        pageElementId = id;
        const el = { [uniqueIdSymbol]: id } as ServerElement;
        pageElement = el;
        if (!config.enableCSSSelector) {
          wasmContext.set_attribute(id, lynxUniqueIdAttribute, id.toString());
        }
        wasmContext.set_attribute(id, 'part', 'page');

        if (config.enableCSSInheritance === true) {
          wasmContext.set_attribute(
            id,
            lynxEnableCSSInheritanceAttribute,
            'true',
          );
        }

        if (config.defaultDisplayLinear === false) {
          wasmContext.set_attribute(
            id,
            lynxDefaultDisplayLinearAttribute,
            'false',
          );
        }
        if (config.defaultOverflowVisible === true) {
          wasmContext.set_attribute(
            id,
            lynxDefaultOverflowVisibleAttribute,
            'true',
          );
        }

        return el as unknown as DecoratedHTMLElement;
      }) as CreatePagePAPI,

      __AppendElement: ((parent: HTMLElement, child: HTMLElement) => {
        const parentId = getUniqueId(parent);
        const childId = getUniqueId(child);
        wasmContext.append_child(parentId, childId);
      }) as AppendElementPAPI,

      __SetAttribute: ((
        element: HTMLElement,
        name: string,
        value:
          | string
          | boolean
          | null
          | undefined
          | UpdateListInfoAttributeValue,
      ) => {
        const el = element as ServerElement;
        let valStr = '';
        if (value == null) {
          valStr = '';
        } else {
          valStr = value.toString();
        }
        wasmContext.set_attribute(el[uniqueIdSymbol], name, valStr);
      }) as SetAttributePAPI & SetAttributePAPIUpdateListInfo,

      __SetInlineStyles: ((
        element: HTMLElement,
        value: string | Record<string, string> | undefined,
      ) => {
        const uniqueId = (element as ServerElement)[uniqueIdSymbol];
        if (!value) {
          wasmContext.remove_attribute(uniqueId, 'style');
        } else {
          if (typeof value === 'string') {
            if (
              !wasmContext.set_inline_styles_in_str(
                uniqueId,
                value,
              )
            ) {
              wasmContext.set_attribute(uniqueId, 'style', value);
            }
          } else if (!value) {
            wasmContext.remove_attribute(uniqueId, 'style');
          } else {
            const vec: string[] = [];
            for (const [k, v] of Object.entries(value)) {
              if (v != null) {
                vec.push(k, v.toString());
              }
            }
            wasmContext.set_inline_styles_in_key_value_vec(
              uniqueId,
              vec,
            );
          }
        }
      }) as SetInlineStylesPAPI,

      __AddInlineStyle: ((
        element: HTMLElement,
        key: string | number,
        value: string | number | null | undefined,
      ) => {
        const uniqueId = (element as ServerElement)[uniqueIdSymbol];
        let valStr: string | null = null;
        if (value != null) {
          valStr = value.toString();
        }
        if (typeof key === 'number') {
          return wasmContext.set_inline_styles_number_key(
            uniqueId,
            key,
            valStr,
          );
        } else {
          return wasmContext.add_inline_style_raw_string_key(
            uniqueId,
            key.toString(),
            valStr,
          );
        }
      }) as AddInlineStylePAPI,

      __ElementAnimate: () => {},

      __FlushElementTree: (() => {
        if (pageElementId !== undefined) {
          mtsBinding.ssrResult = wasmContext.generate_html(pageElementId);
        }
      }),

      __SetID: ((element: HTMLElement, id: string | null) => {
        wasmContext.set_attribute(
          (element as ServerElement)[uniqueIdSymbol],
          'id',
          id ?? '',
        );
      }) as SetIDPAPI,
      __InvokeUIMethod: () => {
        throw new Error('Not yet Implemented');
      },
      __QuerySelector: () => {
        throw new Error('Not yet Implemented');
      },
      __QuerySelectorAll: () => {
        throw new Error('Not yet Implemented');
      },
      // SSR does not recognize gestures, but gesture-bearing bundles still
      // need the PAPIs to exist while their main-thread code is evaluated.
      __SetGestureDetector: () => undefined,
      __RemoveGestureDetector: () => undefined,
    },
    wasmContext,
  };
}
