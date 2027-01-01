// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// A list much longer than its window, in two columns: a hundred cells that are
// estimated at 100 px each and are 60 px tall once they are built, 10 px apart.
// The first one spans both columns and sticks to the top. A tap on a cell removes
// the second one.
import { root, useState } from '@lynx-js/react';

import './index.css';

function App() {
  const [removed, setRemoved] = useState(false);
  const cells = Array.from({ length: 100 }, (_, index) => index)
    .filter((index) => !removed || index !== 1);
  return (
    <list id='list' className='list' list-type='flow' span-count={2} sticky>
      {cells.map((index) => (
        <list-item
          key={index}
          item-key={`cell-${index}`}
          estimated-main-axis-size-px={100}
          {...(index === 0 ? { 'sticky-top': true, 'full-span': true } : {})}
        >
          <view
            id={`cell-${index}`}
            className='cell'
            bindtap={() => setRemoved(true)}
          >
            <text>{`cell ${index}`}</text>
          </view>
        </list-item>
      ))}
    </list>
  );
}

root.render(<App />);
