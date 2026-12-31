// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The boxes a press or a wheel may be the browser's own on, and two texts, in a
// column long enough for several flings.
import { root } from '@lynx-js/react';

import { Column, PORT, ROW } from '../web-core-wasm-scroll/column.jsx';

root.render(
  <Column id='column' style={PORT} rows={400}>
    {[
      <x-input id='input' style={ROW} />,
      <x-textarea id='area' style={ROW} />,
      <video id='video' style={ROW} />,
      <x-webview id='web' style={ROW} />,
      <text id='text' style={{ ...ROW, userSelect: 'text' }}>
        some words to press on
      </text>,
      <text id='unselectable' style={ROW}>some words to press on</text>,
    ]}
  </Column>,
);
