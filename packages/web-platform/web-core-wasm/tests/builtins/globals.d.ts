// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { ElementPapi } from '../../ts/builtins/element-papi.ts';

declare global {
  /**
   * A card's worklet runtime's `runWorklet`, which a suite puts on Node's
   * global for `element-papi.ts` to read off its `scope`; the sources
   * declare no global of their own (`globals/bare-names.ts`).
   */
  var runWorklet: ((worklet: unknown, params: unknown[]) => void) | undefined;

  // The PAPI bindings element-papi.test.ts copies onto `globalThis` and then
  // calls as free names.
  var __CreatePage: ElementPapi['__CreatePage'];
  var __CreateElement: ElementPapi['__CreateElement'];
  var __CreateWrapperElement: ElementPapi['__CreateWrapperElement'];
  var __CreateText: ElementPapi['__CreateText'];
  var __CreateImage: ElementPapi['__CreateImage'];
  var __CreateView: ElementPapi['__CreateView'];
  var __CreateScrollView: ElementPapi['__CreateScrollView'];
  var __CreateRawText: ElementPapi['__CreateRawText'];
  var __CreateList: ElementPapi['__CreateList'];
  var __CreateFrame: ElementPapi['__CreateFrame'];
  var __AppendElement: ElementPapi['__AppendElement'];
  var __InsertElementBefore: ElementPapi['__InsertElementBefore'];
  var __RemoveElement: ElementPapi['__RemoveElement'];
  var __ReplaceElement: ElementPapi['__ReplaceElement'];
  var __ReplaceElements: ElementPapi['__ReplaceElements'];
  var __SwapElement: ElementPapi['__SwapElement'];
  var __SetClasses: ElementPapi['__SetClasses'];
  var __SetID: ElementPapi['__SetID'];
  var __GetID: ElementPapi['__GetID'];
  var __GetTag: ElementPapi['__GetTag'];
  var __GetChildren: ElementPapi['__GetChildren'];
  var __GetAttributeByName: ElementPapi['__GetAttributeByName'];
  var __GetAttributeNames: ElementPapi['__GetAttributeNames'];
  var __GetElementUniqueID: ElementPapi['__GetElementUniqueID'];
  var __SetInlineStyles: ElementPapi['__SetInlineStyles'];
  var __SetCSSId: ElementPapi['__SetCSSId'];
  var __SetAttribute: ElementPapi['__SetAttribute'];
  var __UpdateListCallbacks: ElementPapi['__UpdateListCallbacks'];
  var __AddEvent: ElementPapi['__AddEvent'];
  var __GetEvent: ElementPapi['__GetEvent'];
  var __GetEvents: ElementPapi['__GetEvents'];
  var __SetEvents: ElementPapi['__SetEvents'];
  var __AddEventListener: ElementPapi['__AddEventListener'];
  var __RemoveEventListener: ElementPapi['__RemoveEventListener'];
  var __StopPropagation: ElementPapi['__StopPropagation'];
  var __StopImmediatePropagation: ElementPapi['__StopImmediatePropagation'];
  var __CreateEvent: ElementPapi['__CreateEvent'];
  var __DispatchEvent: ElementPapi['__DispatchEvent'];
  var __GetPageElement: ElementPapi['__GetPageElement'];
  var __QuerySelector: ElementPapi['__QuerySelector'];
  var __QuerySelectorAll: ElementPapi['__QuerySelectorAll'];
  var __SetDataset: ElementPapi['__SetDataset'];
  var __GetDataset: ElementPapi['__GetDataset'];
  var __AddDataset: ElementPapi['__AddDataset'];
  var __AddInlineStyle: ElementPapi['__AddInlineStyle'];
  var __FlushElementTree: ElementPapi['__FlushElementTree'];
  var __InvokeUIMethod: ElementPapi['__InvokeUIMethod'];
  var __GetComputedStyleByKey: ElementPapi['__GetComputedStyleByKey'];
  var __WebCoreWasmComputedStyleMap:
    ElementPapi['__WebCoreWasmComputedStyleMap'];
}
