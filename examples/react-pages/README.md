# Independent Android pages

The `pages` entry registers a stateful `Counter` for an Android SDK with
`LynxHost.loadTemplate` and independent page support. Load the bundle once,
then mount the registered component in each native container on the UI thread.

```java
LynxHost host = new LynxViewGroupBuilder().buildHost();
host.loadTemplate(template);

LynxPage first = host.createPage();
first.updateViewport(640, 320);
JavaOnlyMap a = new JavaOnlyMap();
a.putString("label", "A");
first.render("Counter", a);

// Attach the running page when its container is ready.
LynxPageView top = new LynxPageView(activity);
topContainer.addView(top);
first.attach(top);

// The convenience factory returns a view with a new page already attached.
LynxPageView bottom = host.createPageView(activity);
bottomContainer.addView(bottom);
JavaOnlyMap b = new JavaOnlyMap();
b.putString("label", "B");
bottom.getPage().render("Counter", b);
```

Call `loadTemplate` before the first `render`. Each page mounts when the entry
is ready. While loading, `updateProps` and `reload` replace the initial props,
and `release` cancels the mount. To observe load errors, pass a
`LynxViewClient` as the second argument to `loadTemplate`. After a failed
load, release the host and create a new one to retry.

Call `first.detach()` to keep the page running while freeing its view for
reuse. Both `top.getPage()` and `first.getAttachedView()` then return null.
Use `first.attach(otherView)` to display the same counter in an unbound view.
Until attachment, the page can process updates and layout with its last
viewport. Android UI operations wait in the page's queue.

Use `first.updateProps(a)` to preserve local state or `first.reload(a)` to
remount the component. Call `first.release()` to retire a page, including
any retained UI. Call `host.release()` to release all remaining pages and
the shared runtime.

Each page has a separate native ElementManager and Android LynxUIOwner.
The runtime enters the native page before creating elements or applying patches
and restores the previous page on exit. Rebuild the bundle with the matching
runtime and SDK that implement `__EnterPage`, `__LeavePage` and `__ReleasePage`.
A reload preserves the document. Destroying a page releases its document.

The Android instance sends `__PageCreate` with the component name, initial props,
a unique page ID and a viewport. `__PageResize` updates the viewport.
An attached LynxPageView supplies its measured viewport. The measured width and height in physical
pixels determine viewport units and media queries. The parent supplies separate
width and height constraints with modes 0 (unspecified), 1 (exactly) or 2 (at most).
Reloading a page keeps the latest native measurement. The example enables
`enableCSSRule` with `pluginLynxConfig` to encode media queries. The viewport probe
uses `50vw` and `25vh` in portrait, and switches to `50vh` in landscape. The adapter owns a separate native
page handle per instance and flushes only that page. The page protocol also handles prop updates, reloads, destruction and hydration.
The entry registers components without calling `root.render`. Loading the
bundle on a host creates no default document. Each call to `page.render`
creates one independent document, including after the last page is destroyed.

### Independent page styles

In [the Snapshot entry](./src/pages.tsx), import each plain CSS file with the
`?sheet` query, for example `import common from './common.css?sheet'`. The
entry also imports `pageA` and `pageB` from their respective CSS files. Both
pages render the same `.card` view. Pass each page's stylesheets in cascade order.

```tsx
import { PageRegistry } from '@lynx-js/react/experimental/page';

PageRegistry.registerComponent('PageA', () => Card, {
  styleSheets: [common, pageA],
});
PageRegistry.registerComponent('PageB', () => Card, {
  styleSheets: [common, pageB],
});
```

Render `PageA` and `PageB` on separate native page views. Each receives the
common height and its own width. A regular side-effect import such as
`import './bootstrap.css'` belongs to the default stylesheet. The example
includes a conflicting rule to verify it cannot affect independent pages.
Use explicit sheet imports for all native page rules.
The sheet loader currently accepts plain CSS with no preprocessor, CSS Modules,
or asset URL resolution. See `src/sheets.d.ts` for the TypeScript declaration.

Rebuild the bundle with the matching ReactLynx runtime and plugins. The compiler
embeds each sheet as a CSS section. The runtime loads a shared section once and
installs a separate ordered list per native page before its first flush. A page
reload restores its registered sheets. This requires the Android SDK with
independent page support and page-targeted stylesheet APIs.
