// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// A frame as tall as its card, which is 50px, and a box below it.
import { root } from '@lynx-js/react';

root.render(
  <view style={{ display: 'flex', flexDirection: 'column' }}>
    <frame
      id='frame'
      auto-height={true}
      src='/dist/web-core-wasm-scroll-frame.web.bundle'
      style={{ width: '300px' }}
    />
    <view id='below' style={{ width: '30px', height: '20px' }} />
  </view>,
);
