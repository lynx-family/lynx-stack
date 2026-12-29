// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
// Contents an ancestor skips (`content-visibility`), for web-core-wasm
// (`packages/web-platform/web-core-wasm/scripts/card-check.ts`): the `x-input`, the
// scroll-view and the text of a list's first cell, which is skipped when the
// list scrolls far away; a box whose own `content-visibility` a tap on
// `#toggle` turns to `hidden` and back; and an `auto` box far down a
// scroll-view. A tap on `#rename` changes the text of the first cell.
import { root, useState } from '@lynx-js/react';

import './index.css';

function App() {
  const [hidden, setHidden] = useState(false);
  const [renamed, setRenamed] = useState(false);
  return (
    <view>
      <view id='rename' className='button' bindtap={() => setRenamed(true)} />
      <view id='toggle' className='button' bindtap={() => setHidden(!hidden)} />
      <view id='box' className={hidden ? 'box hidden' : 'box'}>
        <x-input id='boxed' className='field' />
      </view>
      <list id='list' className='list' list-type='single' span-count={1}>
        {Array.from(
          { length: 60 },
          (_, index) => (
            <list-item
              key={`cell-${index}`}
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
                <text id={`label-${index}`}>
                  {index === 0 && renamed ? 'new' : 'old'}
                </text>
              </view>
            </list-item>
          ),
        )}
      </list>
      <scroll-view id='page' className='page' scroll-y>
        <view className='before' />
        <view id='auto' className='auto'>
          <view id='leaf' className='leaf' />
        </view>
      </scroll-view>
    </view>
  );
}

root.render(<App />);

if (import.meta.webpackHot) {
  import.meta.webpackHot.accept();
}
