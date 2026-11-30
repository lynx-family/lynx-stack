# LynXML external bundle with a ReactLynx host

The [resource build](./rslib.config.js) uses
`defineExternalBundleRslibConfig` to build each `.lynxml` file in
`xml/` into its own native bundle. To build just the
XML resources, run `pnpm --filter @lynx-js/example-lynxml-external build:resources`
from the repository root.

The build includes two ReactLynx pages:

- [`host.lynx.bundle`](./src/App.jsx) mounts the math renderer with `<Island>`. When the math resource is ready, the sum appears in the host's first frame. The same renderer requests the product after the background listener is ready.
- [`external.lynx.bundle`](./src/ExternalApp.jsx) fetches both bundles in parallel and calls their main-thread and background exports directly.

To debug the XML resources, start the host with `dev`, then run
`pnpm --filter @lynx-js/example-lynxml-external dev:resources` in a second terminal.
It watches both XML files and rebuilds the changed resource with readable scripts.
Reload the host in Explorer to see the change.

| Bundle               | Main-thread section                      | Background section              | Stylesheet |
| -------------------- | ---------------------------------------- | ------------------------------- | ---------- |
| `math.lynx.bundle`   | `math__main-thread` exports `add`        | `math` exports `multiply`       | `math:CSS` |
| `format.lynx.bundle` | `format__main-thread` exports `sumLabel` | `format` exports `productLabel` | —          |

In the direct-loading example, each thread uses `math` to calculate its result and `format` to label it. The
main thread adopts `math:CSS`, so both results, 13 and 42, appear in green.
Rsbuild serves both resource directories during development and copies both bundles
into `dist/` alongside both ReactLynx pages for production.

## LynXML script syntax

Write both `<script thread="main">` and `<script thread="background">` in
both files as CommonJS scripts. Expose functions through `module.exports` so
the host can call them on the object returned by `lynx.loadScript`. The math main section also exports the Island renderer factory `create`. Keep ES
module `import` and `export` declarations in the host or build files.

## Run in Android Lynx Explorer

From the repository root, forward a port to the Android device and start the
example. Use the same port when opening the page in Explorer.

```sh
export PORT=3487
adb reverse "tcp:$PORT" "tcp:$PORT"
pnpm --filter @lynx-js/example-lynxml-external dev
```

In another terminal:

```sh
PORT=3487
adb shell am start -W -n com.lynx.explorer/.LynxViewShellActivity \
  --es lynx_initial_url "http://localhost:$PORT/host.lynx.bundle"
```

To open the direct-loading example, replace `host.lynx.bundle` with `external.lynx.bundle` in the URL.

For a production build, run `pnpm --filter @lynx-js/example-lynxml-external build`
and serve `examples/lynxml-external/dist` on the selected port.
The ReactLynx host uses `source.define` to inject both absolute bundle URLs.
The default uses `localhost` and `PORT` for `adb reverse`. Set
`LYNXML_MATH_BUNDLE_URL` or `LYNXML_FORMAT_BUNDLE_URL` before building or
starting the dev server to point either resource to another server or directory.
