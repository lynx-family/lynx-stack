// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Two boxes without an animation, and the `@keyframes` a spec starts on them:
// `fade` and `sweep`, which a browser can run, and `mixed`, of which it can run
// one property and the engine has to lay out the other.
import { root } from '@lynx-js/react';

import './index.css';

root.render(
  <view>
    <view id='one' className='box' />
    <view id='two' className='box' />
  </view>,
);
