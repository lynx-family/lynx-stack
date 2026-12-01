# LynXML external bundle with a ReactLynx host

The [resource build](./rslib.config.js) uses
`defineExternalBundleRslibConfig` to build each `.lynxml` file in
`xml/` into its own native bundle. To build just the
XML resources, run `pnpm --filter @lynx-js/example-lynxml-external build:resources`
from the repository root.

The [ReactLynx host](./src/App.jsx) mounts the math renderer with
`<Island entry={{ url: __MATH_BUNDLE_URL__, name: 'math' }} props={{ a: 6, b: 7 }} />`.
When the resource is ready, the sum (13) appears in the host's first frame.
The same renderer requests the product (42) when its background listener is ready.
The Island adapter adopts the math stylesheet, so both results appear in green.

To debug the XML resources, start the host with `dev`, then run
`pnpm --filter @lynx-js/example-lynxml-external dev:resources` in a second terminal.
It watches both XML files and rebuilds the changed resource with readable scripts.
Reload the host in Explorer to see the change.

| Bundle               | Main-thread section                            | Background section              | Stylesheet |
| -------------------- | ---------------------------------------------- | ------------------------------- | ---------- |
| `math.lynx.bundle`   | `math__main-thread` exports `create` and `add` | `math` exports `multiply`       | `math:CSS` |
| `format.lynx.bundle` | `format__main-thread` exports `sumLabel`       | `format` exports `productLabel` | —          |

The `format` bundle is a separate library of label-formatting functions.
Rsbuild serves both resource directories during development and copies both bundles
into `dist/` alongside `host.lynx.bundle` for production.

## LynXML script syntax

Write both `<script thread="main">` and `<script thread="background">` in
both files as CommonJS scripts. Use `module.exports` for their exports.
The math main section exports the Island renderer factory `create`.
Keep ES module `import` and `export` declarations in the host or build files.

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

For a production build, run `pnpm --filter @lynx-js/example-lynxml-external build`
and serve `examples/lynxml-external/dist` on the selected port.
The ReactLynx host uses `source.define` to inject the math bundle URL.
The default uses `localhost` and `PORT` for `adb reverse`. Set
`LYNXML_MATH_BUNDLE_URL` before building or starting the dev server to load
the math resource from another server or directory.
