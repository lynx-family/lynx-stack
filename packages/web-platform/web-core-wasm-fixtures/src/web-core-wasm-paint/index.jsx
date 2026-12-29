// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
// The paint-only longhands web-core-wasm's engine forwards beside the common
// ones (`packages/web-platform/web-core-wasm/scripts/card-check.ts` reads each back from
// Chrome): `.paint` sets them all to values other than the initial ones, and
// its child inherits the two that inherit. A tap removes the class, so every
// one of them returns to its initial value.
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

if (import.meta.webpackHot) {
  import.meta.webpackHot.accept();
}
