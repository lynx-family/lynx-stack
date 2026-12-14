// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import {
  root,
  runOnMainThread,
  useEffect,
  useMainThreadRef,
  useState,
} from '@lynx-js/react';
import { TransferRegistry } from '@lynx-js/react/experimental/transfer';

import {
  releaseFirstScreens,
  withHeldFirstScreens,
} from './hold-first-screen.js';

export function FirstFrameWorklet(props: Record<string, unknown>) {
  const name = typeof props['name'] === 'string' ? props['name'] : 'Transfer';
  const revision = Number(props['revision'] ?? 0);
  const calls = useMainThreadRef(0);
  const [completed, setCompleted] = useState(0);
  function increment() {
    'main thread';
    console.info('[transfer-first-frame]', name, revision, ++calls.current);
    return calls.current;
  }
  const run = () => {
    void runOnMainThread<number, typeof increment>(increment)().then(
      setCompleted,
    );
  };
  useEffect(() => {
    // Queue one call per instance; later renders must not schedule an update loop.
    void runOnMainThread<number, typeof increment>(increment)().then(
      setCompleted,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <view style={{ padding: '16px' }}>
      <text>{name}: revision {revision}, completed worklets {completed}</text>
      <text bindtap={run}>Run late worklet</text>
      <text bindtap={releaseFirstScreens}>Deliver held first screens</text>
    </view>
  );
}

withHeldFirstScreens(() =>
  TransferRegistry.registerComponent(
    'FirstFrameWorklet',
    () => FirstFrameWorklet,
  )
);
root.render(
  <text bindtap={releaseFirstScreens}>
    Ordinary page: deliver held first screens
  </text>,
);
