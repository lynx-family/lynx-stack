/* global __MATH_BUNDLE_URL__, __LABEL_BUNDLE_URL__ */
import { Island } from '@lynx-js/islands/react';
import { useState } from '@lynx-js/react';

export function App() {
  const [error, setError] = useState('');
  const [formatEventStatus, setFormatEventStatus] = useState(
    'Waiting for inline BTS event...',
  );
  const [mathEventStatus, setMathEventStatus] = useState(
    'Waiting for external BTS event...',
  );

  return (
    <scroll-view scroll-y className='results'>
      <text className='title'>LynXML Islands</text>
      <view className='island-section'>
        <text className='section-title'>Format Island (Inline)</text>
        <Island
          id='format-island'
          entry={{ name: 'format' }}
          props={{ title: 'Hello from inline Island' }}
          onEvent={(event, callback) => {
            if (event.type === 'formatted') {
              setFormatEventStatus(`Host onEvent (BTS): ${event.title}`);
              callback?.({ badge: 'Verified by host (sync)' });
            }
          }}
          onError={setError}
        />
        <text id='format-event-status' className='event-status'>
          {formatEventStatus}
        </text>
      </view>
      <view className='island-section'>
        <text className='section-title'>Label Island (Sync)</text>
        <Island
          entry={{ url: __LABEL_BUNDLE_URL__, name: 'label', mode: 'sync' }}
          props={{ title: 'Hello from registerIsland' }}
          onError={setError}
        />
      </view>
      <view className='island-section'>
        <text className='section-title'>Math Island (Async)</text>
        <Island
          id='math-island'
          accessibility-label='Math results'
          entry={{ url: __MATH_BUNDLE_URL__, name: 'math' }}
          props={{ a: 6, b: 7 }}
          onEvent={(event, callback) => {
            if (event.type === 'product') {
              setMathEventStatus(
                `Host onEvent (BTS): ${event.a} * ${event.b} = ${event.product}`,
              );
              void Promise.resolve().then(() => {
                callback?.({
                  label: `Host confirmed ${event.product} (async)`,
                });
              });
            }
          }}
          onError={setError}
        />
        <text id='math-event-status' className='event-status'>
          {mathEventStatus}
        </text>
      </view>
      {error && <text className='result'>{error}</text>}
    </scroll-view>
  );
}
