// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { describe, expect, test } from '@rstest/core';
import { Rpc } from '@lynx-js/web-worker-rpc';
import * as endpoints from '@lynx-js/web-core/endpoints';
import type { WorkerStartMessage } from '@lynx-js/web-core/endpoints';
import * as sourceEndpoints from '../ts/client/endpoints.js';

describe('background thread entries', () => {
  test('./endpoints has the endpoints and no other values', () => {
    expect({ ...endpoints }).toEqual({ ...sourceEndpoints });
  });

  test('./background starts a card that answers over ./endpoints', async () => {
    await import('@lynx-js/web-core/background');
    const channel = new MessageChannel();
    const rpc = new Rpc(channel.port1, 'main-to-bg');
    const message: WorkerStartMessage = {
      mainThreadMessagePort: channel.port2,
      initData: {},
      globalProps: {},
      cardType: 'react',
      customSections: {},
      nativeModulesMap: {},
      napiModulesMap: {},
      entryTemplateUrl: 'http://localhost/entry.web.bundle',
      isProfiling: false,
    };
    globalThis.onmessage!(new MessageEvent('message', { data: message }));

    await expect(
      rpc.invoke(endpoints.updateBTSChunkEndpoint, [
        message.entryTemplateUrl,
        {},
      ]),
    ).resolves.toBeUndefined();
    channel.port1.close();
  });
});
