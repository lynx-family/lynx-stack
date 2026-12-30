// Copyright 2023 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import type { NativeApp } from '../../../../types/index.js';
import type { Rpc } from '@lynx-js/web-worker-rpc';
import { dispatchI18nResourceEndpoint } from '../../../endpoints.js';

export function registerUpdateI18nResource(
  mainThreadRpc: Rpc,
  nativeApp: NativeApp,
): void {
  // Cache updates before loadCard so the entry script can read them synchronously.
  mainThreadRpc.registerHandler(dispatchI18nResourceEndpoint, (data) => {
    if (data == null || data === '') return;
    nativeApp.i18nResource.setData(data);
    nativeApp.tt?.GlobalEventEmitter.emit('onI18nResourceReady', []);
  });
}
