// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
// Two overlays for web-core-wasm (`packages/web-platform/web-core-wasm/scripts/card-check.ts`),
// inside a transformed view of a 60px scroll-view, so that a box drawn where
// the card has it would be moved and clipped. `#open` shows the first, whose
// child is as large as the view and has a 20px corner at the right and bottom
// edge that closes it. `#open-through` shows the second, which lets events
// pass and holds one 30px box. `#log` names each event in order.
import { root, useState } from '@lynx-js/react';

import './index.css';

function App() {
  const [shown, setShown] = useState('');
  const [log, setLog] = useState('');
  const note = name => setLog(before => `${before} ${name}`);
  return (
    <view className='page'>
      <view
        id='open'
        className='button'
        style='background-color: blue'
        bindtap={() => setShown('full')}
      />
      <view
        id='open-through'
        className='button'
        style='background-color: green'
        bindtap={() => setShown('through')}
      />
      <view
        id='below'
        className='button'
        style='background-color: orange'
        bindtap={() => note('below')}
      />
      <text id='log'>{log}</text>
      <scroll-view className='scroller' scroll-y>
        <view className='moved'>
          <x-overlay-ng
            id='overlay'
            visible={shown === 'full'}
            bindshowoverlay={() => note('show')}
            binddismissoverlay={() => note('dismiss')}
          >
            <view id='full' className='full' bindtap={() => note('full')}>
              <view
                id='corner'
                className='corner'
                catchtap={() => setShown('')}
              />
            </view>
          </x-overlay-ng>
          <x-overlay-ng
            id='through'
            visible={shown === 'through'}
            events-pass-through
          >
            <view id='small' className='small' bindtap={() => setShown('')} />
          </x-overlay-ng>
        </view>
      </scroll-view>
    </view>
  );
}

root.render(<App />);

if (import.meta.webpackHot) {
  import.meta.webpackHot.accept();
}
