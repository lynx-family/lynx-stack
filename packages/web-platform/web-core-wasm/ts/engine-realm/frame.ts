// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// `web-core-wasm:frame` of this runtime: a `<frame>` of a card.
//
// The shared module renders the nested card inside the realm that holds the
// frame, in a `ShadowRealm` over the page's own document. Here a `frame` is
// drawn by a nested `LynxViewElement` on the main thread, as in web-core: the
// engine's UI ops carry its `src`, `data` and `global-props` to that element
// as attributes, its connection is the element's, and the nested card has an
// engine and a BTS Worker of its own. So a written attribute, a
// connection and the disposal of the page leave nothing for this realm to
// do. The nested view's height comes back as a `frameHeight` message
// (`ts/runtime/frame-height.ts`).

export function frameSourceChanged(
  _handle: object,
  _frame: number,
  _src: string | null,
): undefined {
  return undefined;
}

export function frameDataChanged(
  _handle: object,
  _name: 'data' | 'global-props',
  _json: string | null,
): undefined {
  return undefined;
}

export function frameConnectionChanged(
  _handle: object,
  _frame: number,
  _connected: boolean,
): undefined {
  return undefined;
}

export function __WebCoreWasmCloseFrames(onClosed?: () => void): undefined {
  onClosed?.();
  return undefined;
}
