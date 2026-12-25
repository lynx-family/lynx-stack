# Producer guide for shared LynXML

Write one `xml/label.lynxml`. Read `title` from the same lifecycle callbacks whether it comes from page data, Frame data or Island props. Keep host checks and manual registration out of the document.

## Declare the page and render data

Start with this complete main-thread document. For static content, put the text directly inside `<text>` and omit both scripts.

```html
<!doctype lynx>
<lynx engine-version="3.9">
  <page>
    <text class="island-label"/>
  </page>
  <style>
    .island-label { color: #243f7a; font-size: 18px; }
  </style>
  <script thread="main" src="https://unpkg.com/@lynx-js/lynx-runtime/dist/iife/mts.js"></script>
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

- Keep `<page>` in the source. It gives the plugin a tree to mount and remove for each instance. Do not call `__CreatePage` or register a second renderer.
- Put the synchronous Runtime `<script src>` first on its thread. Native pages load the script from the URL. The Island plugin uses the installed factory.
- Use the bare `LynxRuntime` identifier. The plugin binds it inside the script scope. Keep state in that scope and avoid writing to `globalThis`. The host's `lynx` and Element PAPI functions keep their usual meanings.
- Query descendants relative to `options.initPage || __GetPageElement()`. Inside an Island, `__GetPageElement()` still identifies the host page. Use `__GetElementUniqueID(__GetPageElement())` when a native API requires the page ID.
- Render initial content synchronously. The host submits the initial tree. Pass the original options to `flushElementTree(options)` on updates and reloads. An Island leaves synchronous render and prop updates to the host's commit. Use the scoped Runtime flush APIs for later asynchronous work. Direct `__FlushElementTree` calls bypass this coordination. Island props replace the previous props. If a native host sends partial updates, merge the relevant fields and honor resets.
- Register cleanup for timers and application-owned subscriptions with `LynxRuntime.onDestroy`. The plugin removes the mounted view on disposal.
- Use standard `<script src>` for additional files. The Island loader combines synchronous scripts in document order on each thread. Declare each top-level binding once. Use raw JavaScript and CSS without CDATA.

## Add background interaction

For an uppercase reply, keep the main Runtime and replace only `draw` above. Draw immediately and send the latest title once the background thread is ready.

```js
let latest;
let revision = 0;
let ready = false;

function draw(data) {
  latest = { title: data.title || 'Hello, Lynx!', revision: ++revision };
  __SetAttribute(raw, 'text', latest.title);
  if (ready) LynxRuntime.sendMessage('label:format', latest);
}

LynxRuntime.onMessage('label:result', result => {
  if (result.revision !== revision) return;
  __SetAttribute(raw, 'text', result.title);
  LynxRuntime.flushElementTree();
});

LynxRuntime.onMessage('label:ready', () => {
  if (ready) return;
  ready = true;
  if (latest) LynxRuntime.sendMessage('label:format', latest);
});
LynxRuntime.sendMessage('label:probe', {});
```

Insert these scripts before `</lynx>` in the same document.

```html
<script thread="background" src="https://unpkg.com/@lynx-js/lynx-runtime/dist/iife/bts.js"></script>
<script thread="background">
  const page = LynxRuntime.bindPage();

  page.onMessage('label:format', ({ title, revision }) => {
    page.sendMessage('label:result', { title: title.toUpperCase(), revision });
  });

  function announceReady() {
    page.sendMessage('label:ready', {});
  }
  page.onMessage('label:probe', announceReady);
  announceReady();
</script>
```

The probe and ready signal cover either native startup order. Send `{}` for empty signals. The revision ignores stale replies. Each Island can reuse the same event names because the runtime routes messages per mount.

Keep Element PAPI calls on the main thread. Send serializable values between threads. When the document is ready, [choose the output](./build.md) or hand the XML to the consumer for inline use.
