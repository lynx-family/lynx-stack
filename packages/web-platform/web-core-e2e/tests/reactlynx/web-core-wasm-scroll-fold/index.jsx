// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// A fold view whose header folds by 200px above a column.
import { root } from '@lynx-js/react';

import { Column, FILL, PORT, ROW } from '../web-core-wasm-scroll/column.jsx';

root.render(
  <x-foldview-ng id='fold' style={PORT}>
    <x-foldview-header-ng style={{ width: '100%', height: '200px' }} />
    <x-foldview-toolbar-ng style={ROW} />
    <x-foldview-slot-ng style={FILL}>
      <Column id='inner' style={FILL} />
    </x-foldview-slot-ng>
  </x-foldview-ng>,
);
