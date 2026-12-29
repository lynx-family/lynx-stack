// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The `LynxViewElement` as the entry sees it. The element's class is the client
// program's, so its members are named here and not imported.

import type { InspectedCard, InspectorHook } from '../shared/inspected-card.ts';

export interface InspectableView extends HTMLElement {
  readonly inspectedCard?: InspectedCard | undefined;
  readonly url?: string | undefined;
  inspector?: InspectorHook;
}
