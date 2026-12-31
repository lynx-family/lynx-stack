// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Each text twice, as wide as its characters. The first is sent to the page as
// one text the browser sets. The second has an empty absolute box in it, which
// makes the engine send its runs, each with its advance. The spec serves the
// files of the two `@font-face` rules.
import { root } from '@lynx-js/react';

import { cases } from './cases.js';
import './index.css';

root.render(
  <view>
    {cases.map(({ name, text, style }, at) => (
      <view key={name} className='row'>
        <text id={`loose-${at}`} style={style}>{text}</text>
        <text id={`strict-${at}`} style={style}>
          {text}
          <view className='mark' />
        </text>
      </view>
    ))}
  </view>,
);
