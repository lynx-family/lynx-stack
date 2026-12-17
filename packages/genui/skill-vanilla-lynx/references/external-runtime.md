# Load a background-thread external bundle

Load a bundle built by [`external-build.md`](external-build.md) from background-thread source. Keep `fetchBundle`, `loadScript`, and the loaded exports on the background thread.

## Background loader

```js
const mainThread = lynx.getCoreContext();
const native = lynx.getNative();
const BUNDLE_URL = 'https://example.com/utils.lynx.bundle';

let externalRuntimeDestroyed = false;

function loadUtils(onLoaded) {
  lynx.fetchBundle(BUNDLE_URL, {}).then(function(response) {
    if (externalRuntimeDestroyed) return;
    if (response.code !== 0) {
      lynx.reportError(new Error(`fetchBundle failed: ${response.code}`));
      return;
    }

    let utils;
    try {
      // `utils` matches the rslib entry key from external-build.md.
      utils = lynx.loadScript('utils', { bundleName: response.url });
    } catch (error) {
      lynx.reportError(error);
      return;
    }

    if (externalRuntimeDestroyed) return;
    onLoaded(utils);
  });
}

function cleanupExternalRuntime() {
  externalRuntimeDestroyed = true;
  native.removeEventListener(
    '__DestroyLifetime',
    cleanupExternalRuntime,
  );
}

native.addEventListener(
  '__DestroyLifetime',
  cleanupExternalRuntime,
);
```

The `example.com` URL is a placeholder, not a runnable default. Replace it with an absolute URL that
the target device can reach and that returns bundle bytes. Pass `response.url` as `bundleName`
because it is the URL registered by the runtime after download and decoding. Use the loaded exports
inside the callback because `fetchBundle` is asynchronous.

Do not block first-screen rendering or critical first-screen requests with non-essential `fetchBundle` calls. Trigger `loadUtils` on user interaction (see [`assets/examples/external-bundle.lynxml`](../assets/examples/external-bundle.lynxml) for a complete tap-triggered `.lynxml` flow) or defer warmup until after first paint, and keep the destroy guard so a pending fetch never loads code or dispatches after teardown:

```js
function onRunExternalAction() {
  loadUtils(function(utils) {
    if (externalRuntimeDestroyed) return;
    const total = utils.add(1, 2);
    mainThread.dispatchEvent({
      type: 'ExternalResult',
      data: { total },
    });
  });
}
```

## Main-thread handoff

Receive that result through the paired main-thread bridge. Keep Element PAPI mutation and flushing
on the main thread:

```js
const native = lynx.getNative();
const backgroundThread = lynx.getJSContext();

function onExternalResult(event) {
  const total = event.data?.total;
  if (typeof total !== 'number' || !resultRawText) return;

  __SetAttribute(resultRawText, 'text', String(total));
  __FlushElementTree();
}

function cleanupExternalResult() {
  backgroundThread.removeEventListener('ExternalResult', onExternalResult);
  native.removeEventListener('__DestroyLifetime', cleanupExternalResult);
}

backgroundThread.addEventListener('ExternalResult', onExternalResult);
native.addEventListener('__DestroyLifetime', cleanupExternalResult);
```

`resultRawText` is the retained main-thread Element PAPI RawText leaf under its parent Text node. Never send a node handle, a function, or
another runtime handle through the cross-thread event; send JSON-compatible data only.
