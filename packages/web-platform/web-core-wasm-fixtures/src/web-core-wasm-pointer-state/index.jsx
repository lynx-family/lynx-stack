// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
// `:active` and `:hover` for web-core-wasm
// (`packages/web-platform/web-core-wasm/scripts/pointer-state-check.ts`): a `.box` is red
// while it is pressed and half transparent while it is hovered. No box
// has a listener until a tap on `#listen`, from which `#heard` hears four
// pointer events and `#log` names them in order. `#tall` is what a finger
// scrolls. `#picture`, whose source the check serves, is pressed and moved.
import { root, useState } from '@lynx-js/react';

import './index.css';

function App() {
  const [log, setLog] = useState('');
  const [hears, setHears] = useState(false);
  const note = name => setLog(before => `${before} ${name}`);
  const listeners = {
    bindpointerdown: () => note('down'),
    bindpointerup: () => note('up'),
    bindpointerover: () => note('over'),
    bindpointerout: () => note('out'),
  };
  return (
    <view>
      <view id='first' className='box' />
      <view id='second' className='box' />
      <view id='heard' className='box' {...(hears ? listeners : {})} />
      <scroll-view className='scroller' scroll-y>
        <view id='tall' className='box tall' />
      </scroll-view>
      <view
        id='listen'
        className={hears ? 'button heard' : 'button'}
        bindtap={() => setHears(true)}
      />
      <image id='picture' className='box' src='/media/picture.svg' />
      <text id='log'>{log}</text>
    </view>
  );
}

root.render(<App />);

if (import.meta.webpackHot) {
  import.meta.webpackHot.accept();
}
