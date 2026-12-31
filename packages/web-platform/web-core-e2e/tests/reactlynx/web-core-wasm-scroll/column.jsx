// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The scroller the scrolling cards of web-core-wasm share: a column of rows 50px
// tall, `<id>0`, `<id>1` and so on. The card keeps each `scroll`, `tap` and
// `longpress` the column hears in `heard` of its scope, as `<type> <id>`.

export function Column({ id, style, rows = 40, children = [] }) {
  const note = (event) => {
    'main thread';
    (globalThis.heard ??= []).push(`${event.type} ${id}`);
  };
  return (
    <scroll-view
      id={id}
      style={style}
      scroll-orientation='vertical'
      main-thread:bindscroll={note}
      main-thread:bindtap={note}
      main-thread:bindlongpress={note}
    >
      {Array.from({ length: rows }, (_, at) => (
        <view
          key={at}
          id={`${id}${at}`}
          style={{
            width: '100%',
            height: '50px',
            backgroundColor: at % 2 ? 'silver' : 'white',
          }}
        >
          {children[at]}
        </view>
      ))}
    </scroll-view>
  );
}

export const PORT = { width: '300px', height: '300px' };
export const FILL = { width: '100%', height: '100%' };
export const ROW = { width: '100%', height: '50px' };
