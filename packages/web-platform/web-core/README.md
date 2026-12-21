# @lynx-js/web-core

Lynx3 Web Platform runtime core

## Usage

### use an open CDN

#### unpkg

```html
<script src="https://unpkg.com/@lynx-js/web-core/dist/client_prod/static/js/client.js" type="module"></script>
<link rel="stylesheet" href="https://unpkg.com/@lynx-js/web-core/dist/client_prod/static/css/client.css">
```

#### jsdelivr

```html
<script src="https://cdn.jsdelivr.net/npm/@lynx-js/web-core/dist/client_prod/static/js/client.js" type="module"></script>
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/@lynx-js/web-core/dist/client_prod/static/css/client.css">
```

### bundle with your project

```javascript
import '@lynx-js/web-core/client';

document.body.innerHTML = `
<lynx-view 
  style="height:100vh; width:100vw;" 
  url="http://localhost:3000/main.web.bundle"
>
</lynx-view>`;
```

### Thread context events

In a background script, use `lynx.getJSContext()` to dispatch events
synchronously to listeners on the same card's background thread. Use
`lynx.getCoreContext()` to send events to, or receive events from, the main
thread. The two contexts do not share listeners.

In a main-thread script, use `lynx.getCoreContext()` for synchronous events
within the current view and `lynx.getJSContext()` to communicate with the
background thread. During SSR, both getters return `{}`; register listeners
and dispatch events only on the client.

### External Lynx XML resources

The browser loads raw JavaScript and Lynx CSS for both XML documents and
precompiled web bundles. The synchronous server renderer does not fetch them.

```xml
<lynx engine-version="4.2">
  <base href="https://cdn.example.org/app/" />
  <style src="theme.css" />
  <style>.title { color: red; }</style>
  <page><text class="title">Hello</text></page>
  <script thread="main" src="init.js" />
  <script thread="background" async src="metrics.js" />
</lynx>
```

Absolute URLs work directly. Relative URLs require a single self-closing
`<base>` with an absolute hierarchical URL before the first relative reference.
Each block accepts either a nonempty `src` or inline content. HTTP(S) requests
fire the view's `fetch` event.

Default main scripts finish before the view starts later resources. Default
background scripts execute in order on the card's worker without delaying
rendering. An external script with `async` runs when ready, even when written
as `async="false"`. Inline scripts ignore `async`. Scripts cannot use `defer`.
Share state between scripts on one thread through `globalThis`.
Styles apply in declaration order before first render. A failed request is
logged and skipped.

### Lynx XML lifecycle events

Listen for render and data updates on `lynx.getEngine()` during main-thread script execution. On either thread, listen for card destruction on `lynx.getNative()`:

```javascript
const native = lynx.getNative();
const timer = setInterval(() => {}, 1000);
native.addEventListener('__DestroyLifetime', () => {
  clearInterval(timer);
});
```

The event runs synchronously before the background lifetime hook and card
teardown. It has `type: '__DestroyLifetime'` and `data: undefined`. Each card
has its own event sources, including cards that share a worker. Use
`native.removeEventListener('__DestroyLifetime', callback)` to unsubscribe.

### Enable profiling

Profiling is off by default. Add `is-profiling` to enable it for a view:

```html
<lynx-view is-profiling url="https://example.com/main.web.bundle" style="height:100vh; width:100vw"></lynx-view>
```

You can also set `view.isProfiling = true` before loading the view. An absent
attribute, `is-profiling="false"`, or `view.isProfiling = false` disables profiling.
The value is read once when the view instance is created and passed to the
background worker at startup. Changes require reloading the view.
`lynx.performance.isProfileRecording()` returns `true` only when profiling
is enabled for that view and the browser supports User Timing marks and measures.

### Enable mouse-drag scrolling

To make `<scroll-view>` respond to mouse dragging like a touchscreen, import
the optional plugin before the client:

```javascript
import '@lynx-js/web-core/plugins/scroll-view-mouse-drag';
import '@lynx-js/web-core/client';
```

The plugin only changes `<scroll-view>` and leaves native touch scrolling
unchanged.

To enable `<animax-view>`, install `@lynx-js/animax` and import the opt-in
side-effect entry:

```javascript
import '@lynx-js/web-core/animax';
```

### Resolve image resources

Set `resolveResource` before loading a view to resolve `<image>` and
`<filter-image>` sources and placeholders against your asset directory:

```typescript
import type { LynxViewElement } from '@lynx-js/web-core/client';
import '@lynx-js/web-core/client';

const view = document.createElement('lynx-view') as LynxViewElement;
view.style.cssText = 'height: 100vh; width: 100vw';
view.resolveResource = (src) =>
  new URL(src, 'https://example.com/assets/').href;
view.url = 'https://example.com/main.web.bundle';
document.body.append(view);
```

The hook runs synchronously for image loads, placeholder preloads, and error
fallbacks. It receives the original `src` or `placeholder` value; the element's
attributes remain unchanged. Images resolve their URLs again when connected or
moved to another shadow-root host. Changing the hook does not reload images that
are already connected. Without a hook, URLs are used unchanged. This hook does
not resolve CSS URLs or bundle URLs.

### Expose main-thread modules

Set `mainThreadModules` before loading the view to provide synchronous host
methods to main-thread scripts:

```typescript
import type { LynxViewElement } from '@lynx-js/web-core/client';
import '@lynx-js/web-core/client';

const view = document.createElement('lynx-view') as LynxViewElement;
view.mainThreadModules = {
  DeviceInfo: {
    invoke(method) {
      if (method === 'getPlatform') return 'web';
      throw new Error(`Unknown method: ${method}`);
    },
  },
};
view.url = 'https://example.com/main.web.bundle';
document.body.append(view);
```

Main-thread code can call `lynx.module('DeviceInfo')?.invoke('getPlatform')`.
Modules belong to each view, and each lookup reads the current map. Missing
modules return `undefined`, as do module lookups during server rendering.
These objects run on the main thread; background-thread `NativeModules` still
use `nativeModulesMap`. The host controls method access, including any read-only
restrictions, and synchronization of shared data between threads.

## Document

See our website for more information.
