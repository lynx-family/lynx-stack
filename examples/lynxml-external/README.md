# LynXML external bundle with a ReactLynx host

The [resource build](./rslib.config.js) uses
`defineExternalBundleRslibConfig` to build both `.lynxml` files in
`xml/` into `dist-external-bundle/math.lynx.bundle`. To build just the
XML resources, run `pnpm --filter @lynx-js/example-lynxml-external build:resources`
from the repository root. The ReactLynx host at `src/index.jsx` fetches the bundle once.

| Source          | Main-thread section                      | Background section              | Stylesheet |
| --------------- | ---------------------------------------- | ------------------------------- | ---------- |
| `math.lynxml`   | `math__main-thread` exports `add`        | `math` exports `multiply`       | `math:CSS` |
| `format.lynxml` | `format__main-thread` exports `sumLabel` | `format` exports `productLabel` | —          |

Each thread uses `math` to calculate its result and `format` to label it. The
main thread adopts `math:CSS`, so both results, 13 and 42, appear in green.
Rsbuild serves the resource directory during development and copies the resource
into `dist/` alongside the ReactLynx page, `host.lynx.bundle`, for production.

## LynXML script syntax

Write both `<script thread="main">` and `<script thread="background">` in
both files as CommonJS scripts. Expose functions through `module.exports` so
the host can call them on the object returned by `lynx.loadScript`. Keep ES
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

For a production build, run `pnpm --filter @lynx-js/example-lynxml-external build`
and serve `examples/lynxml-external/dist` on the selected port.
The ReactLynx host uses `source.define` to inject the absolute math bundle URL.
The default uses `localhost` and `PORT` for `adb reverse`. Set
`LYNXML_MATH_BUNDLE_URL` before building or starting the dev server to load the
resource from another server or directory.
