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

| Calling thread | `lynx.getJSContext()` | `lynx.getCoreContext()` |
| -------------- | --------------------- | ----------------------- |
| Background     | Dispatch locally      | Send to main            |
| Main           | Send to background    | Dispatch locally        |

Local dispatch runs listeners synchronously on the same context of the same
card. For cross-thread events, listen on the receiving thread's context for
the **sender**: for example, a main-thread send via `getJSContext()` reaches
background listeners on `getCoreContext()`, not on `getJSContext()`.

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
