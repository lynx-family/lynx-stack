// Copyright 2023 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { NativeTTObject } from '../../../../types/index.js';
import type { Rpc } from '@lynx-js/web-worker-rpc';
import { publishEventEndpoint } from '../../../endpoints.js';

export function registerPublishEventHandler(
  rpc: Rpc,
  tt: NativeTTObject,
): void {
  if (!tt.publishEvent) {
    rpc.registerHandlerLazy(publishEventEndpoint, tt, 'publishEvent');
    return;
  }
  rpc.registerHandler(publishEventEndpoint, (...args) => {
    const fn = tt.publishEvent;
    if (typeof fn !== 'function') {
      return;
    }
    const appInstance =
      (tt as unknown as Record<string, unknown>)['appInstance'];
    const proto = Object.getPrototypeOf(tt) as Record<string, unknown> | null;
    // Skip lynx-core's default Card-mode `publishEvent` (and bound fallbacks
    // restored by older cache-events runtimes) when `appInstance` is nullish.
    if (
      appInstance == null
      && (fn === proto?.['publishEvent'] || fn.name === 'bound publishEvent')
    ) {
      return;
    }
    return fn.apply(tt, args);
  });
}
