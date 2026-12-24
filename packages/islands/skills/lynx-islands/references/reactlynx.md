# Consumer guide for ReactLynx

Import `Island` from `@lynx-js/islands/react`. It owns the host `<view>` and handles loading, mounting, background readiness, updates and disposal. Other DSLs can implement the [host adapter contract](./runtime.md#consumer).

## Mount and update an Island

For an external Island, get its bundle URL, entry name and props from the producer. Use the URL of the compiled bundle as `bundleUrl`. Tap **Change title** to update the same mount.

```jsx
import { Island } from '@lynx-js/islands/react';
import { useState } from '@lynx-js/react';

export function LabelDemo({ bundleUrl }) {
  const [title, setTitle] = useState('Hello, Lynx!');
  return (
    <view>
      <Island entry={{ url: bundleUrl, name: 'label' }} props={{ title }} />
      <text
        bindtap={() =>
          setTitle(t =>
            t === 'Hello, Lynx!' ? 'Hello, World!' : 'Hello, Lynx!'
          )}
      >
        Change title
      </text>
    </view>
  );
}
```

For an [inline Island](./build.md#consumer), register `label` alongside `pluginReactLynx()` in the host build and change the entry to `entry={{ name: 'label' }}`. The rest of the component stays the same.

Pass JSON-serializable values in `props`. Put callbacks and native view attributes such as `className`, `bindtap` and `ref` directly on `Island`. Updating props reuses the renderer. Changing the URL or name replaces it.

External entries default to `mode: 'async'`. Available bundles can render immediately. Set `entry.mode` to `'sync'` only when waiting up to five seconds on Native is acceptable for the first frame. A timeout or a host without `wait()` continues asynchronously. Changing mode preserves the renderer. Background readiness is independent of this wait.

## Compare a Frame and an Island

Use [one LynXML source](./lynxml.md). Set `pageUrl` to the [native XML](./build.md#native-page-or-frame) and `bundleUrl` to the compiled Island bundle. Change `title` in the host to update both views.

```jsx
import { Island } from '@lynx-js/islands/react';

export function Compare({ pageUrl, bundleUrl, title }) {
  const data = { title };
  return (
    <view>
      <frame
        src={pageUrl}
        data={data}
        style={{ width: '100%', height: '40px' }}
      />
      <Island entry={{ url: bundleUrl, name: 'label' }} props={data} />
    </view>
  );
}
```

## Handle loading and errors

Use a static node for a simple `fallback`, or render the loading and error states separately. Call `retry()` to clear a cached failure and try again.

```jsx
<Island
  entry={{ url: bundleUrl, name: 'label' }}
  props={{ title }}
  fallback={state =>
    state.status === 'loading'
      ? <text>Loading…</text>
      : <text bindtap={state.retry}>{state.error} · Retry</text>}
  onError={reportError}
  onMetrics={recordMetrics}
/>;
```

- `onError(message)` receives loading, rendering and event errors. Failures after mounting and background-only failures leave mounted content in place.
- `onMetrics(metrics)` receives one snapshot per mount with available load duration, native pipeline timing or error details. Unmounting before paint can yield a partial snapshot.

## Handle host events

For a [custom renderer](./runtime.md#producer), handle `context.emit(event)` with `onEvent` on the background thread. Prefer updating host state and passing new props back. For a direct reply, return a JSON-serializable value or Promise. See the [tap example](./runtime.md#handle-host-events). Shared LynXML's `LynxRuntime.sendMessage` delivers messages between the two threads of the same mount.

The producer's Promise resolves to `undefined` if the handler is absent, throws or rejects. Failures reach `onError` or the default reporter. Removing the handler, switching entries or unmounting resolves pending replies to `undefined`. Changing the handler keeps the renderer mounted.
