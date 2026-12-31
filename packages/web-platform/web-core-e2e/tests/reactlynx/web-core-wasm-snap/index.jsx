// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Two scrollers that snap. `#snap` does so to its items by the properties of the
// card, under a scroll padding, and its third item has a scroll margin. `#pager`
// does it by the engine's own rules for a pager, without a declaration here.
import { root } from '@lynx-js/react';

import './index.css';

root.render(
  <view>
    <scroll-view id='snap' className='scroller snapping' scroll-y>
      {[0, 1, 2, 3, 4].map((at) => (
        <view key={at} className={at === 2 ? 'item shifted' : 'item'} />
      ))}
    </scroll-view>
    <x-viewpager-ng id='pager' className='scroller'>
      {[0, 1, 2].map((at) => <x-viewpager-item-ng key={at} />)}
    </x-viewpager-ng>
  </view>,
);
