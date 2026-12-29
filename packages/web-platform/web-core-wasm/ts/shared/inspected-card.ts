// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What an inspector (`ts/cdp/`) gets of the card a `LynxViewElement` shows. The
// inspector is a program of its own and shares no module instance with the
// client, so it reaches the card through the element: `inspectedCard` of
// `ts/client/lynx-view.ts` answers this object.
//
// The card's tree and styles are in the engine's Worker and are asked for
// (`inspector-calls.ts`). An answer comes after the flushes posted before it are
// applied, so what the page has then is what the answer is of.

import type { InspectorAnswer, InspectorCalls } from './inspector-calls.ts';

export interface InspectedCard {
  /** Makes one call; no answer when the card is over before it. */
  ask<Call extends keyof InspectorCalls>(
    call: Call,
    ...args: Parameters<InspectorCalls[Call]>
  ): Promise<InspectorAnswer<ReturnType<InspectorCalls[Call]>> | undefined>;
  /** The wire id of the engine's node an element of the page draws, or is inside of. */
  idOf(target: Node): number | null;
  elementOf(id: number): HTMLElement | undefined;
}

/** What an inspector sets on the view. */
export interface InspectorHook {
  /** A card was disposed. */
  reset(notify?: boolean): void;
  /** A flush was applied. */
  flushed?(): void;
}
