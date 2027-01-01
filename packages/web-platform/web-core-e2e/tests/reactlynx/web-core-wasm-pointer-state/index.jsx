// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// `:active` and `:hover`: a `.box` is red while it is pressed and half
// transparent while it is hovered. `#tall` is what a finger scrolls, and `#picture`
// is pressed and moved. No box has a listener until a tap on `#listen`, from which
// `#heard` hears four pointer events, whose names `#log` has in their order.
import { root, useState } from '@lynx-js/react';

import picture from '../../../resources/firefox-logo.png';
import './index.css';

function App() {
  const [log, setLog] = useState('');
  const [hears, setHears] = useState(false);
  const note = (name) => setLog((before) => `${before} ${name}`);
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
      <scroll-view className='scroller' scroll-y>
        <view id='tall' className='box tall' />
      </scroll-view>
      <image id='picture' className='box' src={picture} />
      <view id='heard' className='box' {...(hears ? listeners : {})} />
      <view
        id='listen'
        className={hears ? 'button listening' : 'button'}
        bindtap={() => setHears(true)}
      />
      <text id='log'>{log}</text>
    </view>
  );
}

root.render(<App />);
