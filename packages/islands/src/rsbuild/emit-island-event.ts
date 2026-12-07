// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { IslandEvent } from '../background.js';

export function emitIslandEvent<Event extends IslandEvent = IslandEvent>(
  instanceId: string,
  event: Event,
): void {
  if (
    !instanceId || typeof lynx === 'undefined'
    || typeof lynx.getJSModule !== 'function'
  ) {
    return;
  }
  lynx.getJSModule('GlobalEventEmitter')?.emit(
    '@lynx-js/islands:event:' + instanceId,
    [event],
  );
}
