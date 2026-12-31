// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// `#weights` has a text of each weight around the one from which a browser makes
// a regular file bold itself, which is 600. `#nested` is a bold text with another
// in it. Its `text-maxline` has the engine place each run of it.
import { root } from '@lynx-js/react';

import './index.css';

root.render(
  <view>
    <view id='weights'>
      <text className='medium'>Medium</text>
      <text className='semibold'>Semibold</text>
      <text className='bold'>Bold</text>
      <text className='black'>Black</text>
    </view>
    <text id='nested' className='strict' text-maxline='1'>
      I am bold
      <text className='red'>and red</text>
    </text>
  </view>,
);
