// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Contents an ancestor skips (`content-visibility`): the input, the scroll-view
// and the text of the first cell of `#list`, which is skipped when the list
// scrolls far away, and a box with an `auto` of the card's own far down `#page`.
// `#boxed` is an input nothing skips.
import { root } from '@lynx-js/react';

import './index.css';

root.render(
  <view>
    <view className='box'>
      <x-input id='boxed' className='field' />
    </view>
    <list id='list' className='list' list-type='single' span-count={1}>
      {Array.from({ length: 60 }, (_, index) => (
        <list-item
          key={index}
          item-key={`cell-${index}`}
          estimated-main-axis-size-px={80}
        >
          <view id={`cell-${index}`} className='cell'>
            {index === 0 && <x-input id='typed' className='field' />}
            {index === 0 && (
              <scroll-view id='inner' className='inner' scroll-y>
                <view className='tall' />
              </scroll-view>
            )}
            <text id={`label-${index}`}>{`label ${index}`}</text>
          </view>
        </list-item>
      ))}
    </list>
    <scroll-view id='page' className='page' scroll-y>
      <view className='before' />
      <view id='auto' className='auto'>
        <view id='leaf' className='leaf' />
      </view>
    </scroll-view>
  </view>,
);
