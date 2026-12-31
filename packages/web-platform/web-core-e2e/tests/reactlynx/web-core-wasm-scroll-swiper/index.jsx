// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// A circular swiper of three items, each as wide as the swiper.
import { root } from '@lynx-js/react';

import { FILL, PORT } from '../web-core-wasm-scroll/column.jsx';

root.render(
  <x-swiper id='swiper' style={PORT} circular>
    {[0, 1, 2].map((at) => (
      <x-swiper-item key={at} id={`item${at}`} style={FILL} />
    ))}
  </x-swiper>,
);
