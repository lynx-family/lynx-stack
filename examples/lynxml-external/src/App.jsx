/* global lynx, __MATH_BUNDLE_URL__ */
import { runOnMainThread, useEffect, useState } from '@lynx-js/react';

function formatSumOnMainThread(bundleName, a, b) {
  'main thread';
  const stylesheet = globalThis.__LoadStyleSheet('math:CSS', bundleName);
  if (stylesheet === null) throw new Error('Missing math:CSS section');
  globalThis.__AdoptStyleSheet(stylesheet);
  const math = lynx.loadScript('math__main-thread', { bundleName });
  const format = lynx.loadScript('format__main-thread', { bundleName });
  return format.sumLabel(a, b, math.add(a, b));
}

async function loadResults() {
  'background only';
  const response = await lynx.fetchBundle(__MATH_BUNDLE_URL__, {});
  if (response.code !== 0) throw new Error(response.errorMsg);
  const bundleName = response.url;
  const math = lynx.loadScript('math', { bundleName });
  const format = lynx.loadScript('format', { bundleName });
  const a = 6;
  const b = 7;
  const productLabel = format.productLabel(a, b, math.multiply(a, b));
  const sumLabel = await runOnMainThread(formatSumOnMainThread)(
    bundleName,
    a,
    b,
  );
  return { sumLabel, productLabel };
}

export function App() {
  const [results, setResults] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    loadResults().then(setResults, reason => setError(String(reason)));
  }, []);

  return (
    <view className='results'>
      <text className='title'>External bundle results</text>
      {results
        ? (
          <>
            <text className='result positive'>{results.sumLabel}</text>
            <text className='result positive'>{results.productLabel}</text>
          </>
        )
        : <text className='result'>{error || 'Loading math bundle…'}</text>}
    </view>
  );
}
