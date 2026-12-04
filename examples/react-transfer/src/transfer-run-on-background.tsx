// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { root, runOnBackground, useState } from '@lynx-js/react';
import { TransferRegistry } from '@lynx-js/react/experimental/transfer';

import {
  releaseFirstScreens,
  withHeldFirstScreens,
} from './hold-first-screen.js';

export function FirstScreenRunOnBackground(props: Record<string, unknown>) {
  const name = typeof props['name'] === 'string' ? props['name'] : 'Transfer';
  const [calls, setCalls] = useState(0);
  function onBackground() {
    'background only';
    console.info('[transfer-run-on-background]', name, 'received tap');
    setCalls(value => value + 1);
  }
  function onTap() {
    'main thread';
    void runOnBackground(onBackground)();
  }
  return (
    <view style={{ padding: '16px' }}>
      <text>{name}: background calls {calls}</text>
      <text main-thread:bindtap={onTap}>Call runOnBackground</text>
      <text bindtap={releaseFirstScreens}>Deliver held first screens</text>
    </view>
  );
}

withHeldFirstScreens(() =>
  TransferRegistry.registerComponent(
    'FirstScreenRunOnBackground',
    () => FirstScreenRunOnBackground,
  )
);
root.render(
  <text bindtap={releaseFirstScreens}>
    Ordinary page: deliver held first screens
  </text>,
);
