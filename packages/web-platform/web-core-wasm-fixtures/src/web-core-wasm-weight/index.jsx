// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
// One text for each weight that decides whether a browser synthesizes bold
// over a regular file (`packages/web-platform/web-core-wasm/scripts/card-check.ts`): it does
// from 600 up.
import { root } from '@lynx-js/react';

import './index.css';

function App() {
  return (
    <view>
      <text className='medium'>Medium</text>
      <text className='semibold'>Semibold</text>
      <text className='bold'>Bold</text>
      <text className='black'>Black</text>
    </view>
  );
}

root.render(<App />);

if (import.meta.webpackHot) {
  import.meta.webpackHot.accept();
}
