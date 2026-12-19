// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { useState } from '@lynx-js/react';
import { PageRegistry } from '@lynx-js/react/experimental/page';

import './bootstrap.css';
import common from './common.css?sheet';
import { Counter } from './Counter.js';
import pageA from './page-a.css?sheet';
import pageB from './page-b.css?sheet';

function DemoCard({ label }: { label: string }) {
  const [count, setCount] = useState(0);
  const alternate = count % 2 === 1;
  const width = label === 'A' ? (alternate ? 60 : 25) : (alternate ? 40 : 75);
  return (
    <view className='panel' flatten={false}>
      <view className='row'>
        <text className='name'>Page {label}</text>
        <text className='file'>page-{label.toLowerCase()}.css</text>
      </view>
      <view className='meter'>
        <view className='row'>
          <text className='selector'>
            {alternate ? '.card.alternate' : '.card'}
          </text>
          <text className='percent'>{width + '%'}</text>
        </view>
        <view className='track'>
          <view className={alternate ? 'card alternate' : 'card'} />
        </view>
      </view>
      <view className='row'>
        <text className='count'>{'切换次数  ' + count}</text>
        <view className='button' bindtap={() => setCount(value => value + 1)}>
          <text className='button-label'>切换样式</text>
        </view>
      </view>
    </view>
  );
}

export function Card(props: Record<string, unknown>) {
  if (props['probe']) {
    return (
      <view
        flatten={false}
        className='viewport-probe'
        id={String(props['label'])}
      />
    );
  }
  if (props['demo']) return <DemoCard label={String(props['label'])} />;
  return <view flatten={false} className='card' id={String(props['label'])} />;
}

PageRegistry.registerComponent('PageA', () => Card, {
  styleSheets: [common, pageA],
});
PageRegistry.registerComponent('PageB', () => Card, {
  styleSheets: [common, pageB],
});

PageRegistry.registerComponent('Counter', () => Counter);
