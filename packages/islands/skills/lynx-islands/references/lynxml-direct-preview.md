# Preview a LynXML Island directly in a native host

Read this reference only when the Island source needs to open directly in a native host for debugging. Start with the [LynXML authoring guide](./lynxml.md) for the renderer and background interactions; [building and host integration](./build.md) have their own reference. The examples below extend `label.lynxml` and reuse the same `createLabel` renderer.

Keep the Island's renderer and styles and add a document-local `mountAsPage(createRenderer, defaultProps, onEvent?)` adapter. Use the main-thread capabilities from `@lynx-js/lynx-runtime` to connect page rendering, data updates, reloads, destruction and flushing to the Island renderer. The adapter also supplies `context.emit`, so the renderer runs unchanged in both environments.

## Preview a declarative page

A static `<page>` needs no adapter. For a scripted `<page>`, use the same factory in both branches below. In the preview adapter’s `onRenderPage` callback, read the page already created by the document with `const page = __GetPageElement()` in place of `__CreatePage`. Pass `root: page` alongside `page`, `container: page`, `pageId` and `emit` to the renderer. In an Island, `root` is the instance view. In preview it is the native page, whose lifetime belongs to the engine. Only invoke optional lifecycle methods that the renderer implements.

For hosts that accept only script-based LynXML, first run `lynxml build --target lynx counter.lynxml -o counter.preview.lynxml` and serve the output. The generated page listener runs before the preview callback. Keep the declarative document as the Island build input.

## Add the preview entry

Add the following entry before `createLabel` in the main script. If the document already calls `registerIsland(createLabel)`, replace that call:

```js
if (typeof __ISLAND__ !== 'undefined' && __ISLAND__) {
  registerIsland(createLabel);
} else {
  mountAsPage(createLabel, { title: 'Hello from Island preview' });
}
```

This example uses the optional `pluginIslands()` helper, which defines `__ISLAND__` as `true` and supplies `registerIsland` for the build. With another build setup, define the flag as `true` in both thread scripts and keep the producer's own `create` export, such as `module.exports.create = createLabel`, in the Island branch. Opening the raw document takes the fallback and mounts the same renderer in a local page.

## Implement mountAsPage with Lynx Runtime

The raw `.lynxml` needs the main-thread runtime script inline. From a project with `@lynx-js/lynx-runtime` installed, read its version and prebuilt IIFE:

```sh
node -p "require('@lynx-js/lynx-runtime/package.json').version"
cat "$(node -p "require.resolve('@lynx-js/lynx-runtime/iife/mts')")"
```

Add the following function to the same main script. Before opening the document, replace the placeholder between the `BEGIN` and `END` comments with the exact IIFE contents and record the installed version in the `BEGIN` comment. The IIFE declares the function-local `LynxRuntime` used by the adapter.

```js
function mountAsPage(createRenderer, defaultProps, onEvent) {
  // BEGIN @lynx-js/lynx-runtime iife/mts (replace with installed version)
  /* Insert the exact contents of @lynx-js/lynx-runtime/iife/mts here. */
  // END @lynx-js/lynx-runtime iife/mts

  let renderer, props;

  // Stand in for the host's onEvent: resolve with its return value, or undefined.
  function emit(event) {
    if (!renderer) return Promise.resolve(undefined);
    return Promise.resolve()
      .then(() => (onEvent ? onEvent(event) : undefined))
      .catch(error => {
        lynx.reportError(error instanceof Error ? error : String(error));
        return undefined;
      });
  }

  LynxRuntime.onRenderPage(data => {
    if (renderer) return;
    const page = __CreatePage('0', 0);
    props = { ...defaultProps, ...data };
    renderer = createRenderer();
    renderer.render({
      page,
      container: page,
      pageId: __GetElementUniqueID(page),
      emit,
    }, props);
  });

  function update(data, options) {
    if (renderer) {
      const previous = options.resetPageData || options.reloadTemplate
        ? defaultProps
        : props;
      props = { ...previous, ...data };
      renderer.update(props);
    }
    LynxRuntime.flushElementTree(options);
  }

  LynxRuntime.onUpdateData(update);
  LynxRuntime.onReload(update);
  LynxRuntime.onDestroy(() => {
    if (renderer) renderer.dispose();
    renderer = props = undefined;
  });
}
```

`onRenderPage` supplies the initial data, and the engine submits the first frame when its callback returns. The adapter merges incremental data into props and resets to defaults plus incoming data on a page-data reset or template reload. It passes the original update or reload options to `flushElementTree(options)` and disposes the renderer through `onDestroy`. Lynx Runtime owns the native lifecycle bindings.

## Preview host events

The adapter gives the renderer the same `context.emit(event)` contract as a host, so producer code never branches on the environment. Without a third argument, `emit` resolves to `undefined` like a host with no `onEvent`. To exercise reply handling, pass a preview handler that logs the event and returns a stub reply:

```js
mountAsPage(createLabel, { title: 'Hello from Island preview' }, event => {
  console.info('[island preview] event', event);
  if (event.type === 'submit') return { status: 'saved' };
  return undefined;
});
```

The preview handler runs on the main thread, while a real host's `onEvent` runs on the background thread, so keep it to logging and stub replies. Like the host, a thrown or rejected handler reports the error and resolves the emit to `undefined`, and calls after `onDestroy` resolve to `undefined`.

Keep the inlined runtime and all preview setup inside `mountAsPage`. Run preview-only listeners, global assignments and other setup exclusively from the fallback branch on **each thread**. The production optimizer can then remove the preview adapter and its runtime from the Island build. The document's `<style>` serves both the host-mounted Island and its native preview; use styles that work inside the Island container.

## Start background interaction in preview

The adapter above previews a renderer that draws from props alone. To preview the [background interaction example](./lynxml.md#add-background-interaction), wait for both the renderer and the background request listener before calling `onBackgroundReady` with the latest props. `onRenderPage` alone does not establish background readiness.

Reuse the renderer's `onBackgroundReady` for initialization in both environments. The Island host calls it after loading the background entry; the preview adapter calls it with `props` after receiving readiness and mounting the renderer. Host events go through the adapter's `emit` described in [Preview host events](#preview-host-events).

Inside `mountAsPage`, after declaring `renderer` and `props`, add:

```js
let backgroundReady = false;
let started = false;

function startBackground() {
  if (!renderer || !backgroundReady || started) return;
  started = true;
  if (renderer.onBackgroundReady) renderer.onBackgroundReady(props);
}

LynxRuntime.onMessage('preview-ready', () => {
  backgroundReady = true;
  startBackground();
});
LynxRuntime.sendMessage('preview-probe', {});
```

Also call `startBackground()` immediately after `renderer.render(...)` in the `onRenderPage` callback. In the background script, append the following after registering the `uppercase` request listener:

```js
if (!(typeof __ISLAND__ !== 'undefined' && __ISLAND__)) {
  function announceReady() {
    main.dispatchEvent({ type: 'preview-ready', data: {} });
  }
  main.addEventListener('preview-probe', announceReady);
  announceReady();
}
```

If the main thread starts first, it receives the background announcement. If the background thread starts first, it answers the main thread's probe. Registering the ready listener before sending the probe avoids losing the reply. The `started` guard calls the renderer's readiness hook once, even if both messages arrive. Lynx Runtime removes the preview's message subscriptions on destruction, and the renderer's `dispose` removes its own reply listener. The Island build removes this preview handshake from both scripts.

Send an explicit `{}` payload for readiness messages. Native `ContextProxy.dispatchEvent` requires a `data` property, so include it even when the message has no business data.

## Open the raw document

After adding the preview entry, adapter and runtime, expose the raw `label.lynxml` through the project's development server and open its URL in a LynXML-capable native host. Use an address reachable from the device.

For local Android debugging, forward the development server's port with `adb reverse tcp:<port> tcp:<port>`, then open `http://localhost:<port>/label.lynxml`. Use the file's actual served path and reload the document after editing the Island.
