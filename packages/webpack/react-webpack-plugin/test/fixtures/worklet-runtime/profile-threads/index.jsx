// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { root, useState } from '@lynx-js/react';

function App() {
  const [count, setCount] = useState(0);
  return <text bindtap={() => setCount(count + 1)}>{count}</text>;
}

root.render(<App />);
