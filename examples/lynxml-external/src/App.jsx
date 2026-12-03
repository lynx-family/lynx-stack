/* global __MATH_BUNDLE_URL__, __LABEL_BUNDLE_URL__ */
import { Island } from '@lynx-js/islands/react';
import { useState } from '@lynx-js/react';

export function App() {
  const [error, setError] = useState('');
  return (
    <view className='results'>
      <text className='title'>External bundle results</text>
      <Island
        entry={{ url: __LABEL_BUNDLE_URL__, name: 'label', mode: 'sync' }}
        props={{ title: 'Hello from registerIsland' }}
        onError={setError}
      />
      <Island
        id='math-island'
        accessibility-label='Math results'
        entry={{ url: __MATH_BUNDLE_URL__, name: 'math' }}
        props={{ a: 6, b: 7 }}
        onError={setError}
      />
      {error && <text className='result'>{error}</text>}
    </view>
  );
}
