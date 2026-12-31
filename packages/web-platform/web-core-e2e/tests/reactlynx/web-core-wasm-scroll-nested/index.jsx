// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Scrollers inside a column: a row that scrolls sideways, a frame whose card
// scrolls and a frame whose card does not.
import { root } from '@lynx-js/react';

import { Column, PORT, ROW } from '../web-core-wasm-scroll/column.jsx';

root.render(
  <Column id='outer' style={PORT}>
    {[
      <scroll-view id='inner' style={ROW} scroll-orientation='horizontal'>
        {[0, 1, 2].map((at) => (
          <view key={at} style={{ width: '200px', height: '50px' }} />
        ))}
      </scroll-view>,
      <frame
        id='scrolls'
        style={ROW}
        src='/dist/web-core-wasm-scroll-frame.web.bundle'
      />,
      <frame id='still' style={ROW} src='/dist/basic-pink-rect.web.bundle' />,
    ]}
  </Column>,
);
