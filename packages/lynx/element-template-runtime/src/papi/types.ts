// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

export type Attributes = Record<string, unknown>;
export type Element = object;

// The subset of Element PAPI consumed by the polyfill. Keep host types local
// so installing the package doesn't change a project's global declarations.
export interface ElementPAPI {
  __CreatePage(id: string, cssId: number): Element;
  __CreateElement(tag: string, pageId: number): Element;
  __CreateRawText(text: string): Element;
  __GetElementUniqueID(element: Element): number;
  __AppendElement(parent: Element, child: Element): Element;
  __InsertElementBefore(
    parent: Element,
    child: Element,
    before?: Element,
  ): Element;
  __RemoveElement(parent: Element, child: Element): Element;
  __ReplaceElement(child: Element, previous: Element): Element;
  __SwapElement?(a: Element, b: Element): void;
  __ReplaceElements?(
    parent: Element,
    children: Element | Element[],
    previous?: Element | Element[] | null,
  ): void;
  __SetAttribute(element: Element, key: string, value: unknown): void;
  __SetID(element: Element, value: unknown): void;
  __SetClasses(element: Element, value: unknown): void;
  __SetCSSId(elements: Element[], id: number, entry?: string): void;
  __SetInlineStyles(element: Element, styles: unknown): void;
  __SetDataset(element: Element, dataset: Attributes): void;
  __AddEvent(
    element: Element,
    type: string,
    name: string,
    value: unknown,
  ): void;
  __SetGestureDetector(
    element: Element,
    id: number,
    type: number,
    config: Attributes,
    relations: unknown,
  ): void;
  __RemoveGestureDetector(element: Element, id: number): void;
  __CreateList(
    pageId: number,
    mount: (
      list: Element,
      listId: number,
      index: number,
      operationID: number,
    ) => number,
    recycle: (list: Element, listId: number, sign: number) => void,
    info: Attributes,
    mountBatch: (
      list: Element,
      listId: number,
      indexes: number[],
      operationIDs: number[],
      reuse: boolean,
      async: boolean,
    ) => void,
  ): Element;
  __FlushElementTree(element?: Element, options?: Attributes): void;
}
