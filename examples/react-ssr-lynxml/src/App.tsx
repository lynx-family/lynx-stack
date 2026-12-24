import { useInitData, useMainThreadRef, useState } from '@lynx-js/react';
import type { MainThread } from '@lynx-js/types';

import type { PageInitData } from './types.js';

export function App() {
  const initData = useInitData() as unknown as Partial<PageInitData>;
  const [badge] = useState('ReactLynx SSR -> .lynxml');
  const [count, setCount] = useState(initData.initialCount ?? 0);
  const [items, setItems] = useState(initData.items ?? []);
  const heroRef = useMainThreadRef<MainThread.Element | null>(null);

  const taps = useMainThreadRef(0);
  const onHeroTap = () => {
    'main thread';
    taps.current++;
    heroRef.current?.setAttribute('data-taps', String(taps.current));
    heroRef.current?.setStyleProperty(
      'opacity',
      taps.current % 2 ? '0.7' : '1',
    );
  };

  const headline = initData.headline ?? 'ReactLynx Server Rendering';
  const subtitle = initData.subtitle
    ?? 'Static first-screen .lynxml rendered via Preact and hydrated on Lynx for Web.';

  return (
    <page id='ssr-page' className='ssr-page'>
      <view className='shell'>
        <view
          className='hero'
          main-thread:ref={heroRef}
          main-thread:bindtap={onHeroTap}
        >
          <text id='badge' className='badge'>{badge}</text>
          <text id='headline' className='headline'>{headline}</text>
          <text id='subtitle' className='subtitle'>{subtitle}</text>
        </view>

        <view className='counter-bar'>
          <text id='counter-value' className='counter-value'>
            {`Count: ${count}`}
          </text>
          <view className='counter-actions'>
            <view
              id='add-item-btn'
              className='counter-btn counter-btn-secondary'
              bindtap={() => {
                setItems((prev) => [
                  ...prev,
                  {
                    id: `item-${prev.length + 1}`,
                    title: `Hydrated Card #${prev.length + 1}`,
                    tag: 'Client',
                    summary:
                      'Appended dynamically into the hydrated SSR container.',
                  },
                ]);
              }}
            >
              <text className='counter-btn-text'>+Card</text>
            </view>
            <view
              id='increment-btn'
              className='counter-btn'
              bindtap={() => {
                setCount((prev) => prev + 1);
              }}
            >
              <text className='counter-btn-text'>+1</text>
            </view>
          </view>
        </view>

        <view id='feed-list' className='feed'>
          {items.map((item) => (
            <view key={item.id} className='card'>
              <view className='card-header'>
                <text className='card-title'>{item.title}</text>
                <text className='card-tag'>{item.tag}</text>
              </view>
              <text className='card-summary'>{item.summary}</text>
            </view>
          ))}
        </view>

        <view style={{ paddingTop: 4 }}>
          <text className='footer'>
            Rendered with @lynx-js/react/server and ready for Lynx for Web.
          </text>
        </view>
      </view>
    </page>
  );
}
