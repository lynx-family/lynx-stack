// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// A text field that refuses the letters from a to z. The card keeps the value of
// each `input` in `heard` of its scope.
import { root } from '@lynx-js/react';

root.render(
  <x-input
    id='field'
    input-filter='[a-z]'
    style={{ width: '200px', height: '30px' }}
    main-thread:bindinput={(event) => {
      'main thread';
      (globalThis.heard ??= []).push(event.detail.value);
    }}
  />,
);
