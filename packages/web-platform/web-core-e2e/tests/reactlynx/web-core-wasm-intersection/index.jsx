// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Targets of `lynx.createIntersectionObserver`: one in sight, one that `#root`
// clips, one below the fold of `#scroller`, one under the view and one that is not
// displayed. The background script leaves its `lynx` in its Worker, so that a spec
// makes the observers.
import { root } from '@lynx-js/react';

import './index.css';

if (__BACKGROUND__) globalThis.cardLynx = lynx;

root.render(
  <view>
    <view id='target' className='target' />
    <view id='root' className='root'>
      <view id='half' className='half' />
    </view>
    <scroll-view id='scroller' className='scroller' scroll-y>
      <view className='space' />
      <view id='far' className='far' />
      <view className='end' />
    </scroll-view>
    <view id='below' className='below' />
    <view id='hidden' className='hidden' />
  </view>,
);
