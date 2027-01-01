// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// `boundingClientRect` of a node (`__InvokeUIMethod`, `SelectorQuery`'s
// `invoke`), answered from the element the main thread draws.
//
// Of the methods every element has it is the one that runs here: its
// rectangle is the element's DOM rectangle relative to the `LynxViewElement`,
// transforms and the browser's own scrolling included, as web-core's
// `createInvokeUIMethod.ts` answers it. The others are the engine's
// (`invokeElementMethod`); a web view and a sound have methods of their own
// (`media-elements.ts`).

import type { ElementRect } from './protocol.js';

/**
 * The rectangle of `element`. A node with no box has no element: web-core's
 * is in the page, where a browser gives it a zero rectangle at the page's
 * origin, and web-core subtracts the view's origin from that one too.
 */
export function elementRect(
  element: HTMLElement | undefined,
  id: string,
  host: HTMLElement,
): ElementRect {
  const rect = element?.getBoundingClientRect() ?? new DOMRect();
  const origin = host.getBoundingClientRect();
  return {
    id,
    left: rect.left - origin.left,
    right: rect.right - origin.left,
    top: rect.top - origin.top,
    bottom: rect.bottom - origin.top,
    width: rect.width,
    height: rect.height,
  };
}
