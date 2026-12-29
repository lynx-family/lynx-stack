// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
// The scrolling properties of a card
// (`packages/web-platform/web-core-wasm/scripts/card-check.ts`): `#snap` snaps to its items
// under a scroll padding, the third item has a scroll margin, and `#pager`
// has web-elements' snapping until a tap on it declares `none`.
import { root, useState } from '@lynx-js/react';

import './index.css';

function App() {
  const [free, setFree] = useState(false);
  return (
    <view>
      <scroll-view id='snap' className='scroller snapping' scroll-y>
        {[0, 1, 2, 3, 4].map((at) => (
          <view key={at} className={at === 2 ? 'item shifted' : 'item'} />
        ))}
      </scroll-view>
      <x-viewpager-ng
        id='pager'
        className={free ? 'scroller free' : 'scroller'}
        bindtap={() => setFree(true)}
      >
        {[0, 1, 2].map((at) => (
          <x-viewpager-item-ng key={at} id={`page-${at}`} />
        ))}
      </x-viewpager-ng>
    </view>
  );
}

root.render(<App />);

if (import.meta.webpackHot) {
  import.meta.webpackHot.accept();
}
