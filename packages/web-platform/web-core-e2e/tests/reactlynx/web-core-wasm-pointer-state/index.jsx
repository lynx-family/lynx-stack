// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// `:active` and `:hover`: a `.box` is red while it is pressed and half
// transparent while it is hovered. No box has a listener. `#tall` is what a
// finger scrolls, and `#picture` is pressed and moved.
import { root } from '@lynx-js/react';

import picture from '../../../resources/firefox-logo.png';
import './index.css';

root.render(
  <view>
    <view id='first' className='box' />
    <view id='second' className='box' />
    <scroll-view className='scroller' scroll-y>
      <view id='tall' className='box tall' />
    </scroll-view>
    <image id='picture' className='box' src={picture} />
  </view>,
);
