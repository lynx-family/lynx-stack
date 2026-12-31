// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { root } from '@lynx-js/react';
import './index.css';

function App() {
  return (
    <view>
      <view id='both' class='both' />
      <view id='first' class='first' />
      <view id='second' class='second' />
      <view id='apart' class='apart' />
    </view>
  );
}

root.render(<App></App>);
