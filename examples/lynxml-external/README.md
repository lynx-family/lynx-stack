# LynXML external bundle with a ReactLynx host

The [resource build](./rslib.config.js) uses
`defineExternalBundleRslibConfig` to build each `.lynxml` file in
`xml/` into its own native bundle. To build just the
XML resources, run `pnpm --filter @lynx-js/example-lynxml-external build:resources`
from the repository root.

The [ReactLynx host](./src/App.jsx) mounts the math renderer with
`<Island entry={{ url: __MATH_BUNDLE_URL__, name: 'math', mode: 'sync' }} props={{ a: 6, b: 7 }} />`.
The synchronous mode waits up to five seconds for the Native bundle, allowing
the sum (13) to appear in the host's first frame when it loads within that budget.
If the wait times out, loading continues asynchronously.
The label Island also uses `entry.mode: 'sync'`. Resource URLs contain no
loading-mode query; use `entry.mode` to choose synchronous or asynchronous loading.
The same renderer requests the product (42) when its background listener is ready.
The Island adapter adopts the math stylesheet, so both results appear in green.

To debug the XML resources, start the host with `dev`, then run
`pnpm --filter @lynx-js/example-lynxml-external dev:resources` in a second terminal.
It watches the XML files and rebuilds the changed resource with readable scripts.
Reload the host in Explorer to see the change.

| Bundle               | Main-thread section                            | Background section              | Stylesheet  |
| -------------------- | ---------------------------------------------- | ------------------------------- | ----------- |
| `math.lynx.bundle`   | `math__main-thread` exports `create` and `add` | `math` exports `multiply`       | `math:CSS`  |
| `format.lynx.bundle` | `format__main-thread` exports `sumLabel`       | `format` exports `productLabel` | —           |
| `label.lynx.bundle`  | `label__main-thread` exports `create`          | Handles uppercase requests      | `label:CSS` |

The `format` bundle is a separate library of label-formatting functions.
Rsbuild serves the resource directories during development and copies the bundles
into `dist/` alongside `host.lynx.bundle` for production.

## LynXML script syntax

The [label entry](./xml/label.lynxml) calls `registerIsland(factory)` in its
main script when `__ISLAND__` is true. The Rslib configuration applies
`pluginIslands()` from `@lynx-js/islands/rsbuild` to the label and math bundles.
The plugin defines the boolean flag at build time for both threads.
The host calls the factory for each mounted instance. The label renders its
title immediately, then requests an uppercase copy from the background thread
in `onBackgroundReady`. Each instance uses its own reply event and a revision
number so replies cannot cross instances or overwrite a newer update. The
[math entry](./xml/math.lynxml) exposes the same factory through
`module.exports.create` and exports `add` separately. Its background script
registers its request listener when the entry loads.
Keep ES module `import` and `export` declarations in the host or build files.

## Run in Android Lynx Explorer

From the repository root, forward a port to the Android device and start the
example's development server. It serves both the raw `.lynxml` files and the
built bundles. Use the same port when opening either page in Explorer.

```sh
export PORT=3487
adb reverse "tcp:$PORT" "tcp:$PORT"
pnpm --filter @lynx-js/example-lynxml-external dev
```

### Open the standalone label

Use an Explorer build with native LynXML support. In another terminal, open the
raw document:

```sh
PORT=3487
adb shell am start -W -n com.lynx.explorer/.LynxViewShellActivity \
  --es lynx_initial_url "http://localhost:$PORT/label.lynxml"
```

The standalone page shows `Hello from standalone LynXML` by default and accepts
a `title` through page data. A second row changes from `Background thread: waiting`
to `Background thread: HELLO FROM STANDALONE LYNXML` after the background reply.
Its local `mountAsPage` adapter includes the
prebuilt `@lynx-js/lynx-runtime/iife/mts` script for lifecycle and flushing.
The main thread listens for a ready announcement and sends a probe; the
background thread announces readiness and answers probes after registering its
request listener. This supports either thread starting first. The production
Island build drops the adapter, its runtime and the preview handshake. Refresh the
standalone page after editing the XML.

### Open the Island host

With the same development server running, open the host bundle from another
terminal:

```sh
PORT=3487
adb shell am start -W -n com.lynx.explorer/.LynxViewShellActivity \
  --es lynx_initial_url "http://localhost:$PORT/host.lynx.bundle"
```

For a production build, run `pnpm --filter @lynx-js/example-lynxml-external build`
and serve `examples/lynxml-external/dist` on the selected port.
The ReactLynx host uses `source.define` to inject the math bundle URL.
The default uses `localhost` and `PORT` for `adb reverse`. Set
`LYNXML_MATH_BUNDLE_URL` before building or starting the dev server to load
the math resource from another server or directory.
