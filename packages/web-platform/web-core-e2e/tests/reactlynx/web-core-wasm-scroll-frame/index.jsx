// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The card of the frame that scrolls in `web-core-wasm-scroll-nested`: 100px
// further than the frame is tall.
import { root } from '@lynx-js/react';

import { Column } from '../web-core-wasm-scroll/column.jsx';

root.render(
  <Column id='framed' style={{ width: '300px', height: '50px' }} rows={3} />,
);
