// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
// Scroll-driven animations
// (`packages/web-platform/web-core-wasm/scripts/progress-animations-check.ts`): a coverflow
// swiper, a circular one, and a scroll-view with an item that snaps and
// turns, a sticky one that turns, a sibling on the scroll-view's own `scroll()`
// timeline, and one with an animation on the clock beside its timeline.
import { root } from '@lynx-js/react';

import './index.css';

const ITEMS = [0, 1, 2, 3, 4];

function App() {
  return (
    <view>
      <x-swiper id='cover' className='swiper' mode='coverflow'>
        {ITEMS.map((at) => <x-swiper-item key={at} />)}
      </x-swiper>
      <x-swiper id='circle' className='swiper' mode='coverflow' circular>
        {ITEMS.map((at) => <x-swiper-item key={at} />)}
      </x-swiper>
      <scroll-view id='list' className='list' scroll-y>
        <view id='reveal' className='row reveal' />
        <view id='turn' className='row turn' />
        <view id='group'>
          <view id='stick' className='row stick' />
          <view className='row' />
          <view className='row' />
        </view>
        <view id='ticking' className='row ticking' />
        <view className='row' />
        <view className='row' />
        <view className='row' />
      </scroll-view>
    </view>
  );
}

root.render(<App />);

if (import.meta.webpackHot) {
  import.meta.webpackHot.accept();
}
