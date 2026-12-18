---
title: Experimental Page Registry
group: Documents
---

# Experimental Page Registry

Use `PageRegistry` with an Android SDK supporting independent page roots. A single Snapshot entry registers components for multiple native page views. The host can load the bundle before any page exists.

```tsx
import { PageRegistry } from '@lynx-js/react/experimental/page';

import common from './common.css?sheet';
import detail from './detail.css?sheet';

PageRegistry.registerComponent(
  'Detail',
  ({ pageId }) =>
    function Detail({ title }) {
      return <text id={pageId}>{String(title)}</text>;
    },
  { styleSheets: [common, detail] },
);
```

Register the same names on both threads. Each provider receives the native page ID once on each thread. A page-only entry can omit `root.render`. On the Android UI thread, call `host.loadTemplate(template)` once. Use `LynxPage page = host.createPage()` and call `page.render("Detail", props)` once per page. The host mounts each page when the bundle is ready. You can call `render` without waiting for `onLoadSuccess`.

For headless rendering, set the initial viewport in pixels with `page.updateViewport(width, height)` before rendering. Call `page.attach(view)` to display the page. Each attached view supplies its own viewport. Call `page.detach()` before binding a different view. The page keeps its component state across bindings.

A page adopts the stylesheets in registration order. Pages can share a compiled sheet by importing the same file with `?sheet`. This requires a compatible ReactLynx build plugin.

Use `updateProps` to preserve state and `reload` to remount one component. Calling `page.release()` retires that page ID. The host can create more pages until it is released.
