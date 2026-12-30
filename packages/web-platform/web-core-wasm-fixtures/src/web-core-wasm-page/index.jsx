// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
// The page that `src/engine/tests/sample.rs` of web-core-wasm builds without a
// script engine. The specs in a browser have a copy of it,
// `web-core-e2e/tests/reactlynx/web-core-wasm-page`: nested views with paddings, borders and radii,
// a text that wraps over several lines with a nested text of another colour
// and size and an inline view, an image sized by CSS, a scroll-view with more
// rows than fit, a fixed box against the viewport and one against a
// `contain: paint` view (`fixed-block`). A tap on the button replaces the
// text's first word and toggles the button's `active` class, so the flush
// after it carries only those changes. A key pressed anywhere, a wheel turn
// over the card and a scroll of the list each write what the event carried
// into an `id`, which the browser element has too and which changes no box.
import { root, useState } from '@lynx-js/react';

import './index.css';

const PICTURE =
  'data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' width=\'48\' height=\'32\'%3E%3Crect width=\'48\' height=\'32\' fill=\'%2340a070\'/%3E%3C/svg%3E';
const ROWS = [0, 1, 2, 3, 4, 5, 6, 7];

function App() {
  const [tapped, setTapped] = useState(false);
  const [key, setKey] = useState('');
  const [wheel, setWheel] = useState('');
  const [scrolled, setScrolled] = useState('');
  return (
    <view
      className='card'
      id={`${key}|${wheel}`}
      global-bindkeydown={(event) =>
        setKey(`${event.key} ${event.code} ${String(event.shiftKey)}`)}
      bindwheel={(event) => setWheel(`${event.type} ${String(event.deltaY)}`)}
    >
      <view
        className={tapped ? 'button active' : 'button'}
        bindtap={() => setTapped(!tapped)}
      >
        <view className='badge' />
      </view>
      <text className='body'>
        {tapped ? 'Tapped' : 'Hello'}
        {' from the web-core-wasm engine, '}
        <text className='strong'>laid out</text>
        {' by layout '}
        <view className='dot' />
        {' and drawn here.'}
      </text>
      <image className='picture' src={PICTURE} />
      <scroll-view
        className='list'
        scroll-orientation='vertical'
        id={scrolled}
        bindscroll={(event) =>
          setScrolled(`${event.type} ${String(event.detail.scrollTop)}`)}
      >
        {ROWS.map((row) => <view key={row} className='row' />)}
        <view className='fixed' />
      </scroll-view>
      <view className='contained fixed-block'>
        <view className='pinned' />
      </view>
    </view>
  );
}

root.render(<App />);
