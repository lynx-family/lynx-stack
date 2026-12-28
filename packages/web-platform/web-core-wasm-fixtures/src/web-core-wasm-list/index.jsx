// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
// A list much longer than its window, for web-core-wasm's lazy cells
// (`packages/web-platform/web-core-wasm/scripts/card-check.ts`): a hundred cells estimated
// at 100px each and 60px tall once built, 10px apart, of which the first
// spans both columns and sticks to the top. A tap on a cell
// removes the cell after the first one.
import { root, useState } from '@lynx-js/react';

import './index.css';

function App() {
  const [removed, setRemoved] = useState(false);
  const cells = Array.from({ length: 100 }, (_, index) => index).filter(index =>
    !removed || index !== 1
  );
  return (
    <list id='list' className='list' list-type='flow' span-count={2} sticky>
      {cells.map(index => (
        <list-item
          key={`cell-${index}`}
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

if (import.meta.webpackHot) {
  import.meta.webpackHot.accept();
}
