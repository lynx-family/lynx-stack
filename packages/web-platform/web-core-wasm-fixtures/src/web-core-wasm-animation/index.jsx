// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
// Boxes with no animation of their own, and `@keyframes` for
// `packages/web-platform/web-core-wasm/scripts/card-check.ts` to start on them from the
// main-thread script: `fade` and `sweep`, which a browser can run, `grow`,
// which it cannot because the engine lays the width out, and `mixed`, which
// has both kinds in one rule.
import { root } from '@lynx-js/react';

import './index.css';

function App() {
  return (
    <view id='boxes'>
      <view id='one' className='box' />
      <view id='two' className='box' />
    </view>
  );
}

root.render(<App />);

if (import.meta.webpackHot) {
  import.meta.webpackHot.accept();
}
