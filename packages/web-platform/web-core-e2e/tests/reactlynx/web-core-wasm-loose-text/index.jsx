// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Each text of `cases.ts` twice, in the same style. The first is sent to the page
// as one text the browser sets. The second has an empty absolute box in it, which
// makes the engine send the place of every line. The card keeps every
// selection made, by the text's `id`, in `selections` of its scope. The last text cannot be selected.
import { root } from '@lynx-js/react';

import { cases } from './cases.js';
import './index.css';

const attributes = {
  'text-selection': true,
  'main-thread:bindselectionchange': (event) => {
    'main thread';
    (globalThis.selections ??= []).push({
      id: event.currentTarget.getAttribute('id'),
      ...event.detail,
    });
  },
  'main-thread:bindtap': () => {
    'main thread';
  },
};

root.render(
  <scroll-view className='all' scroll-orientation='vertical'>
    {cases.flatMap(({ name, texts, style, maxline }, at) =>
      ['loose', 'strict'].map((form) => (
        <view key={`${name}, ${form}`} className='row'>
          <text
            id={`${form}-${at}`}
            style={style}
            text-maxline={maxline}
            {...attributes}
          >
            {texts}
            {form === 'strict' && <view className='mark' />}
          </text>
        </view>
      ))
    )}
    <view className='row'>
      <text id='unselectable' style={cases[0].style}>{cases[0].texts}</text>
    </view>
  </scroll-view>,
);
