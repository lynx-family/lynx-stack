// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { useState } from '@lynx-js/react';

export function Counter(props: Record<string, unknown>) {
  const [count, setCount] = useState(0);
  const label = String(props['label']);
  if (props['fixed']) {
    return (
      <view
        flatten={false}
        id={label + '-fixed'}
        style={{
          position: 'fixed',
          bottom: '0px',
          right: '0px',
          width: '50%',
          height: '50%',
          backgroundColor: '#2383ee',
        }}
      />
    );
  }
  return (
    <view
      flatten={false}
      id={label + '-' + count}
      style={{
        width: '100%',
        height: '100%',
        backgroundColor: count % 2 ? '#2383ee' : '#f0c052',
      }}
      bindtap={() => setCount(value => value + 1)}
    >
      <text>{label} {count}</text>
      {count > 0 && <view flatten={false} id='added' />}
    </view>
  );
}
