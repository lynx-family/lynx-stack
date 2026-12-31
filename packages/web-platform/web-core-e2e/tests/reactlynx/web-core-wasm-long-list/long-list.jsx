// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// A list of 10,000 rows in a window of four, for the cases
// `web-core-wasm-long-list*`. Each row is estimated at 100 px and `height` px tall
// once it is built, so that with another height a row changes its size as it is.
const ROWS = 10_000;

export const LongList = ({ height = 100, ...props }) => (
  <list
    id='list'
    list-type='single'
    span-count={1}
    style={{ width: '400px', height: '400px' }}
    {...props}
  >
    {Array.from({ length: ROWS }, (_, index) => (
      <list-item
        key={index}
        item-key={`${index}`}
        estimated-main-axis-size-px={100}
      >
        <view
          id={`cell-${index}`}
          style={{ width: '100%', height: `${height}px` }}
        />
      </list-item>
    ))}
  </list>
);
