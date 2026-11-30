# LynXML external bundle with a ReactLynx host

Rslib builds `math.lynxml` into `dist-external-bundle/math.lynx.bundle`.
Rsbuild serves that directory during development. For production, it copies the
resource into `dist/` alongside the ReactLynx page, `host.lynx.bundle`.
The page fetches the resource, calls `multiply` on the
background thread and `add` on the main thread, and adopts the `math:CSS`
stylesheet. When the resource is already available, the main-thread sum (13) appears with the host's first frame. Once the background listener is ready, the same renderer requests the product (42). Both results appear in green.

## LynXML script syntax

Write both `<script thread="main">` and `<script thread="background">` in
`math.lynxml` as CommonJS scripts. Avoid ES module `import` and `export`
declarations in these blocks. The main section exports `create` and `add`
through `module.exports`. The background section exports `multiply` and
registers the listener that handles multiplication requests.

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
