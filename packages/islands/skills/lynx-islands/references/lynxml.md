# Producer Guide for Shared LynXML

Write one standard `<page>` + `LynxRuntime` document (for example
`xml/label.lynxml`) and read `title` from the same lifecycle callbacks whether
it runs as a standalone page, a Frame, or an Island. Keep host checks and
Island-specific registration calls out of `.lynxml`.

## Declare the Page and Render Data

Start with this main-thread document. For purely static content, put the text
directly inside `<text>` and omit the scripts.

```xml
<!doctype lynx>
<lynx engine-version="3.9">
  <style>
    .island-label { color: #243f7a; font-size: 18px; }
  </style>
  <page>
    <text class="island-label" />
  </page>
  <script thread="main" src="https://unpkg.com/@lynx-js/lynx-runtime@0.0.5/dist/iife/mts.js"></script>
  <script thread="main">
    let raw;

    function draw(data) {
      __SetAttribute(raw, 'text', data.title || 'Hello, Lynx!');
    }

    LynxRuntime.onRenderPage((data, options) => {
      const root = options.initPage || __GetPageElement();
      raw = __CreateRawText('');
      __AppendElement(__GetChildren(root)[0], raw);
      draw(data);
    });

    function update(data, options) {
      draw(data);
      LynxRuntime.flushElementTree(options);
    }

    LynxRuntime.onUpdateData(update);
    LynxRuntime.onReload(update);
  </script>
</lynx>
```

- Keep `<page>` in the source so `pluginIslands()` creates and removes a
  dedicated mount root per Island instance.
- Place a version-pinned synchronous `@lynx-js/lynx-runtime` `<script src>`
  first on each thread (any reachable HTTP(S) origin serving
  `/@lynx-js/lynx-runtime@<version>/dist/iife/{mts,bts}.js` is recognized by
  `pluginIslands()`). Match the pinned version to the installed
  `@lynx-js/islands` runtime version so standalone pages and Islands run the
  same API surface.
- Use the bare `LynxRuntime` identifier and keep instance state in script scope
  (never store per-mount state on `globalThis`).
- Inside an Island, `options.initPage` holds the mount's root view while
  `__GetPageElement()` identifies the host page. Query descendants relative to
  `options.initPage || __GetPageElement()`, and use
  `__GetElementUniqueID(__GetPageElement())` whenever creating page-owned
  elements dynamically.
- Render initial content synchronously and let the host submit it. Pass
  originating `options` to `LynxRuntime.flushElementTree(options)` on
  `onUpdateData` / `onReload`, and use `LynxRuntime.flushElementTree()` or
  `LynxRuntime.requestNextFlush()` for later asynchronous work. Island props
  replace previous props; if a native page sends partial updates, merge relevant
  fields and honor resets.
- Register cleanup for timers, listeners, and subscriptions in
  `LynxRuntime.onDestroy`. The Island wrapper removes the mounted view on
  disposal.
- Keep additional synchronous `<script src>` declarations ordered cleanly and
  declare each top-level `let` / `const` once per thread.

## Add Background Interaction

For an uppercase reply, keep the main Runtime and update `draw` with a
`probe` / `ready` handshake and `revision` guard so replies stay ordered across
either startup order:

```js
let latest;
let revision = 0;
let ready = false;

function draw(data) {
  latest = { title: data.title || 'Hello, Lynx!', revision: ++revision };
  __SetAttribute(raw, 'text', latest.title);
  if (ready) LynxRuntime.sendMessage('label:format', latest);
}

const stopResult = LynxRuntime.onMessage('label:result', result => {
  if (result.revision !== revision) return;
  __SetAttribute(raw, 'text', result.title);
  LynxRuntime.flushElementTree();
});

const stopReady = LynxRuntime.onMessage('label:ready', () => {
  if (ready) return;
  ready = true;
  if (latest) LynxRuntime.sendMessage('label:format', latest);
});

LynxRuntime.onDestroy(() => {
  stopResult();
  stopReady();
});

LynxRuntime.sendMessage('label:probe', {});
```

Insert these background scripts before `</lynx>` in the same document:

```xml
<script thread="background" src="https://unpkg.com/@lynx-js/lynx-runtime@0.0.5/dist/iife/bts.js"></script>
<script thread="background">
  const page = LynxRuntime.bindPage();

  const stopFormat = page.onMessage('label:format', ({ title, revision }) => {
    page.sendMessage('label:result', { title: title.toUpperCase(), revision });
  });

  function announceReady() {
    if (!page.isDestroyed()) page.sendMessage('label:ready', {});
  }
  const stopProbe = page.onMessage('label:probe', announceReady);
  announceReady();

  page.onDestroy(() => {
    stopFormat();
    stopProbe();
  });
</script>
```

Each mounted Island instance gets isolated message routing even when multiple
instances reuse the same message names. Keep Element PAPI calls on the main
thread and pass only JSON-serializable values across threads.

When the document is ready, [choose the output](./build.md) or hand the XML to
the consumer for inline use.
