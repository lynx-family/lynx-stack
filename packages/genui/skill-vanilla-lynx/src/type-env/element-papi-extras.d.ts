// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

// Supplemental Fiber Element PAPI declarations currently missing from
// `@lynx-js/type-element-api@0.0.12`. Remove once published upstream.

declare global {
  function __CleanUp(scope?: unknown): void;
  function __CreateComputation(fn: () => void): unknown;
  function __CreateElementWithProperties(
    tag: string,
    parentComponentUniId: number,
    properties?: Record<string, unknown>,
    info?: ElementInfo,
  ): ElementRef;
  function __CreateMemo<T = unknown>(fn: () => T): unknown;
  function __CreateScope(): unknown;
  function __CreateSignal<T = unknown>(value: T): unknown;
  function __GetComposeContentElement(node: ComposeElementRef): ElementRef;
  function __GetComposeMountElement(node: ComposeElementRef): ElementRef;
  function __GetComputedStyleByKey(node: ElementRef, key: string): string;
  function __GetDiffData(): Record<string, unknown>;
  function __GetScope(): unknown;
  function __InvalidateElement(node: ElementRef): void;
  function __InvokeMethod(
    node: ElementRef,
    method: string,
    params?: Record<string, unknown>,
  ): unknown;
  function __IsPartElement(node: ElementRef): boolean;
  function __MarkAsyncFlushRoot(node: ElementRef, enable?: boolean): void;
  function __OnCleanUp(fn: () => void): void;
  function __ReadSignal<T = unknown>(signal: unknown): T;
  function __RunUpdates(fn: () => void): void;
  function __SetListItemInfoOfTemplate(
    node: ElementRef,
    info: Record<string, unknown>,
  ): void;
  function __UnTrack<T = unknown>(fn: () => T): T;
  function __WriteSignal<T = unknown>(signal: unknown, value: T): void;
}
