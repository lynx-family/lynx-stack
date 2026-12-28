// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What an inspector (`ts/cdp/`) gets of the card a `LynxViewElement` shows. The
// inspector is a program of its own and shares no module instance with the
// client, so it reaches the card through the element: `inspectedCard` of
// `ts/client/lynx-view.ts` answers this object.

import type { Engine } from '../engine/web_core_wasm.js';
import type { CardRequests } from '../runtime/protocol.ts';

export interface InspectedCard {
  /** Read directly, between the calls of the card's program; the answers are those of the last flush. */
  engine: Pick<
    Engine,
    | 'attributeNames'
    | 'boxModel'
    | 'childNodeIds'
    | 'createPage'
    | 'getAttribute'
    | 'getComputedStyleMap'
    | 'inspectorSheetRule'
    | 'matchedStyles'
    | 'nodeOf'
    | 'nodeText'
    | 'nodeType'
    | 'parentNode'
    | 'shadowHost'
    | 'shadowRoot'
    | 'tagName'
    | 'wireId'
  >;
  /** The edits, each of which flushes. */
  calls: Pick<
    CardRequests,
    | 'createInspectorSheet'
    | 'removeInspectorSheet'
    | 'replaceInspectorSheet'
    | 'setInlineStyleText'
  >;
  /** The wire id of the engine's node an element of the page draws, or is inside of. */
  idOf(target: Node): number | null;
  elementOf(id: number): HTMLElement | undefined;
}

/** What an inspector sets on the view, which calls it once a card is disposed. */
export interface InspectorHook {
  reset(notify?: boolean): void;
}
