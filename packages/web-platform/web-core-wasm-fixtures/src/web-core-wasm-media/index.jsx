// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
// The elements web-core-wasm's main thread runs itself
// (`packages/web-platform/web-core-wasm/scripts/card-check.ts`): an `<x-webview>` and an
// `<x-audio-tt>`, with an `<image>` of a CORS mode, one whose source is missing
// beside its placeholder and an `<svg>` of markup that `#redraw` replaces. `#play` and `#reload` call
// their UI methods through a selector query. `#log` names each event and each
// answer in order.
import { root, useState } from '@lynx-js/react';

import './index.css';

const sound = JSON.stringify({ id: 'tone', play_url: '/media/tone.wav' });
const svg = size =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="100%" height="100%"/></svg>`;

function App() {
  const [size, setSize] = useState(20);
  const [log, setLog] = useState('');
  const note = name => setLog(before => `${before} ${name}`);
  const invoke = (selector, method, params) =>
    lynx.createSelectorQuery().select(selector).invoke({
      method,
      params,
      success: result => note(`${method}:${JSON.stringify(result)}`),
      fail: ({ code }) => note(`${method}!${code}`),
    }).exec();
  return (
    <view className='page'>
      <view
        id='play'
        className='button'
        style='background-color: blue'
        bindtap={() => invoke('#sound', 'play')}
      />
      <view
        id='reload'
        className='button'
        style='background-color: green'
        bindtap={() => invoke('#web', 'reload')}
      />
      <view
        id='redraw'
        className='button'
        style='background-color: orange'
        bindtap={() => setSize(40)}
      />
      <text id='log'>{log}</text>
      <x-webview
        id='web'
        className='web'
        src='/media/frame.html'
        bindload={() => note('frame')}
        bindmessage={({ detail }) => note(`message:${detail.msg}`)}
      />
      <x-audio-tt
        id='sound'
        src={sound}
        bindsrcloadingstatechanged={({ detail }) => note(detail.type)}
        bindplaybackstatechanged={({ detail }) => note(`state:${detail.type}`)}
      />
      <image
        id='picture'
        className='picture'
        crossorigin='anonymous'
        src='/media/picture.svg'
        bindload={({ detail }) =>
          note(`picture:${detail.width}x${detail.height}`)}
      />
      <image
        id='missing'
        className='picture'
        placeholder='/media/placeholder.svg'
        src='/media/missing.svg'
        binderror={() => note('missing')}
      />
      <svg id='drawing' content={svg(size)} bindload={() => note('drawing')} />
    </view>
  );
}

root.render(<App />);

if (import.meta.webpackHot) {
  import.meta.webpackHot.accept();
}
