// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// A pager of three pages: a column with more rows than fit, one whose rows fit,
// and a page with nothing to scroll.
import { root } from '@lynx-js/react';

import { Column, FILL, PORT } from '../web-core-wasm-scroll/column.jsx';

root.render(
  <x-viewpager-ng id='pager' style={PORT}>
    <x-viewpager-item-ng style={FILL}>
      <Column id='inner0' style={FILL} />
    </x-viewpager-item-ng>
    <x-viewpager-item-ng style={FILL}>
      <Column id='inner1' style={FILL} rows={2} />
    </x-viewpager-item-ng>
    <x-viewpager-item-ng style={FILL} />
  </x-viewpager-ng>,
);
