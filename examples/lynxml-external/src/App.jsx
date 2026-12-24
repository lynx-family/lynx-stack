/* global __MATH_BUNDLE_URL__, __LABEL_BUNDLE_URL__, __COUNTER_BUNDLE_URL__, __SLOW_LABEL_BUNDLE_URL__, __MISSING_BUNDLE_URL__, __GREETING_XML_URL__, __GREETING_BUNDLE_URL__ */
import { Island } from '@lynx-js/islands/react';
import { useState } from '@lynx-js/react';

function renderIslandFallback(label) {
  return state => (
    <view
      className={state.status === 'error'
        ? 'fallback fallback-error'
        : 'fallback fallback-loading'}
    >
      <text className='fallback-title'>
        {state.status === 'error'
          ? `${label} failed to load`
          : `Loading ${label}...`}
      </text>
      {state.status === 'error' && (
        <>
          <text className='fallback-detail'>{state.error}</text>
          <view className='fallback-retry' bindtap={state.retry}>
            <text className='fallback-retry-text'>Retry</text>
          </view>
        </>
      )}
    </view>
  );
}

function formatMetrics(metrics) {
  if (metrics.error) {
    return `error: ${metrics.error}${
      metrics.loadDuration === undefined ? '' : ` (${metrics.loadDuration}ms)`
    }`;
  }
  if (metrics.pipeline) {
    const p = metrics.pipeline;
    const paint = Math.round(p.paintEnd - p.pipelineStart);
    const mts = Math.round(p.mtsRenderEnd - p.mtsRenderStart);
    const layout = Math.round(p.layoutEnd - p.layoutStart);
    return `load=${
      metrics.loadDuration ?? 0
    }ms | pipeline=${paint}ms (mts=${mts}ms, layout=${layout}ms)`;
  }
  return `load=${metrics.loadDuration ?? 0}ms (cacheHit=${metrics.cacheHit})`;
}

export function App() {
  const [error, setError] = useState('');
  const [count, setCount] = useState(0);
  const [name, setName] = useState('Lynx');
  const [formatEventStatus, setFormatEventStatus] = useState(
    'Waiting for inline Island event...',
  );
  const [formatBadge, setFormatBadge] = useState('Waiting for host');
  const [mathEventStatus, setMathEventStatus] = useState(
    'Waiting for external Island event...',
  );
  const [slowMetrics, setSlowMetrics] = useState('Waiting for metrics...');

  return (
    <scroll-view scroll-y className='results'>
      <text className='title'>LynXML Islands</text>
      <view className='island-section'>
        <text className='section-title'>Counter Island (LynXML page)</text>
        <Island
          id='counter-island'
          entry={{ url: __COUNTER_BUNDLE_URL__, name: 'counter' }}
          props={{ count }}
          fallback={renderIslandFallback('Counter Island')}
          onError={setError}
        />
        <view className='increment' bindtap={() => setCount(n => n + 1)}>
          <text className='increment-text'>+1</text>
        </view>
      </view>
      <view className='island-section'>
        <text className='section-title'>One XML, two renderers</text>
        <text className='greeting-caption'>Frame · greeting.frame.lynxml</text>
        <frame
          id='greeting-frame'
          src={__GREETING_XML_URL__}
          data={{ name }}
          style={{ width: '100%', height: '32px' }}
        />
        <text className='greeting-caption'>Island · greeting.lynx.bundle</text>
        <Island
          id='greeting-island'
          entry={{ url: __GREETING_BUNDLE_URL__, name: 'greeting' }}
          props={{ name }}
          fallback={renderIslandFallback('Greeting Island')}
          onError={setError}
        />
        <view
          className='increment'
          bindtap={() => setName(value => value === 'Lynx' ? 'World' : 'Lynx')}
        >
          <text className='increment-text'>Change name</text>
        </view>
      </view>
      <view className='island-section'>
        <text className='section-title'>Format Island (Inline)</text>
        <Island
          id='format-island'
          entry={{ name: 'format' }}
          props={{ title: 'Hello from inline Island', badge: formatBadge }}
          fallback={renderIslandFallback('Format Island')}
          onEvent={event => {
            if (event.type === 'formatted') {
              setFormatEventStatus(`Host onEvent: ${event.title}`);
              setFormatBadge('Verified by host (props)');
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
          fallback={renderIslandFallback('Label Island')}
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
          fallback={renderIslandFallback('Math Island')}
          onEvent={async event => {
            if (event.type === 'product') {
              setMathEventStatus(
                `Host onEvent: ${event.a} * ${event.b} = ${event.product}`,
              );
              await Promise.resolve();
              return {
                label: `Host confirmed ${event.product} (async return)`,
              };
            }
          }}
          onError={setError}
        />
        <text id='math-event-status' className='event-status'>
          {mathEventStatus}
        </text>
      </view>
      <view className='island-section'>
        <text className='section-title'>Slow Island (Async Loading)</text>
        <Island
          id='slow-island'
          entry={{ url: __SLOW_LABEL_BUNDLE_URL__, name: 'label' }}
          props={{ title: 'Loaded after 2.5s delay' }}
          fallback={renderIslandFallback('Slow Island')}
          onMetrics={metrics => setSlowMetrics(formatMetrics(metrics))}
          onError={setError}
        />
        <text id='slow-metrics' className='event-status'>
          {slowMetrics}
        </text>
      </view>
      <view className='island-section'>
        <text className='section-title'>Missing Island (Fallback Error)</text>
        <Island
          id='missing-island'
          entry={{ url: __MISSING_BUNDLE_URL__, name: 'missing' }}
          props={{}}
          fallback={renderIslandFallback('Missing Island')}
          onError={() => undefined}
        />
      </view>
      {error && <text className='result'>{error}</text>}
    </scroll-view>
  );
}
