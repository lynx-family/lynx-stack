// Copyright 2027 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { root, useEffect, useInitData, useState } from '@lynx-js/react';
import './index.css';

const PALETTE = [
  '#2563eb',
  '#7c3aed',
  '#db2777',
  '#ea580c',
  '#059669',
  '#0891b2',
];

function buildItems(count, revision, mode, taps) {
  const items = new Array(count);
  const offset = mode === 'reorder' ? (revision * 17) % count : 0;
  let checksum = 0;
  for (let index = 0; index < count; index += 1) {
    const id = (index + offset) % count;
    const mutated = mode === 'reorder'
      || (mode === 'partial' && index % 4 === revision % 4);
    const delta = mutated ? revision * 3 + taps : taps;
    const score = ((id * 13 + 7 + delta) % 997) + 10;
    const hot = (id + delta) % 3 === 0;
    checksum = (checksum + score + (hot ? 1 : 0)) | 0;
    items[index] = {
      id,
      hot,
      score,
      color: PALETTE[(id + (mutated ? revision : 0)) % PALETTE.length],
      title: `Item #${id} · Rev ${mutated ? revision : 0}`,
      subtitle: `Category ${(id % 8) + 1} · Batch ${delta}`,
      tag: hot ? 'FEATURED' : 'STANDARD',
    };
  }
  return { items, checksum };
}

function App() {
  const initData = useInitData() || {};
  const count = Number(initData.count) > 0 ? Number(initData.count) : 120;
  const revision = Number(initData.revision) || 0;
  const mode = initData.mode || 'initial';

  const [hydrated, setHydrated] = useState(false);
  const [taps, setTaps] = useState(0);

  useEffect(() => {
    setHydrated(true);
  }, []);

  const { items, checksum } = buildItems(count, revision, mode, taps);

  return (
    <view
      id='bench-sentinel'
      className='feed-page'
      data-revision={String(revision)}
      data-hydrated={hydrated ? '1' : '0'}
      data-taps={String(taps)}
      data-count={String(count)}
      data-checksum={String(checksum)}
    >
      <view className='feed-header'>
        <text className='feed-header-title'>
          {`ReactLynx Feed (${count} items · rev ${revision})`}
        </text>
        <view
          id='bench-tap-trigger'
          className='feed-action-btn'
          bindtap={() => {
            setTaps((prev) => prev + 1);
          }}
        >
          <text className='feed-action-text'>{`Refresh (${taps})`}</text>
        </view>
      </view>
      <scroll-view className='feed-scroll' scroll-orientation='vertical'>
        {items.map((item) => (
          <view
            key={item.id}
            id={`feed-item-${item.id}`}
            data-score={String(item.score)}
            className={item.hot ? 'feed-card feed-card-hot' : 'feed-card'}
          >
            <view
              className='card-badge'
              style={{ backgroundColor: item.color }}
            >
              <text className='card-badge-text'>{String(item.id % 99)}</text>
            </view>
            <view className='card-body'>
              <text className='card-title'>{item.title}</text>
              <text className='card-subtitle'>{item.subtitle}</text>
            </view>
            <view className='card-meta'>
              <text className='card-price'>{`$${item.score}`}</text>
              <text className='card-tag'>{item.tag}</text>
            </view>
          </view>
        ))}
      </scroll-view>
    </view>
  );
}

root.render(<App />);
