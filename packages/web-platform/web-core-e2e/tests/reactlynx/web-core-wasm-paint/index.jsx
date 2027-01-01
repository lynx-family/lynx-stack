// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The properties that only change how a box is painted and that the engine hands
// to the browser unchanged. `#target` sets them all to values other than the
// initial ones, and `#child` inherits the two that inherit. A tap takes the class
// with them away.
import { root, useState } from '@lynx-js/react';

import './index.css';

function App() {
  const [plain, setPlain] = useState(false);
  return (
    <view
      id='target'
      className={plain ? 'box' : 'box paint'}
      bindtap={() => setPlain(true)}
    >
      <view id='child' className='child' />
    </view>
  );
}

root.render(<App />);
