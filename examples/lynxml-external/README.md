# Inline and external LynXML Islands in a ReactLynx host

The [ReactLynx host](./src/App.jsx) shows seven Islands with the same renderer
contract, `fallback` handling (`loading` and `error` states with `retry`), and different resource locations:

| Island     | Resource                         | Loading                                                                                                      |
| ---------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `counter`  | `counter.lynx.bundle`            | Uses `<page>` for the initial UI and updates a text node when the host increments the count                  |
| `greeting` | `greeting.lynx.bundle`           | Uses the same XML as the adjacent native frame and receives the same name                                    |
| `format`   | Compiled into `host.lynx.bundle` | Available with the host; emits one-way `context.emit` events to `onEvent` and renders host state via `props` |
| `label`    | `label.lynx.bundle`              | Explicit `mode: 'sync'`, waiting up to five seconds on Native                                                |
| `math`     | `math.lynx.bundle`               | Default `async`, emitting `context.emit` events and awaiting the async `onEvent` return value                |
| `slow`     | `/slow/label.lynx.bundle`        | Default `async` delayed by 2.5s in the dev server to showcase the `loading` fallback                         |
| `missing`  | `missing.lynx.bundle` (404)      | Demonstrates `fallback` transitioning from `loading` to `error` with `retry()`                               |

The [host build](./rsbuild.config.js) declares `format.lynxml` as an inline
resource. Application code references its name without importing the XML file:

```js
pluginIslands({ inline: { format: './xml/format.lynxml' } });
```

```jsx
<Island
  entry={{ name: 'format' }}
  props={{ title: 'Hello from inline Island' }}
/>;
```

An omitted URL is equivalent to `url: 'default'`. The build reads and watches the
XML resource and includes its main script, background script and CSS in the host.
The title and waiting text render from initial props. After the background entry
executes, `onBackgroundReady` requests an uppercase title. Host resources do not
use the external `mode` policy.

The [resource build](./rslib.config.js) uses
`defineExternalBundleRslibConfig` for the four external resources. Each bundle
takes its engine version from its XML entry.

| Bundle                 | Main-thread section                                 | Background section         | Stylesheet     |
| ---------------------- | --------------------------------------------------- | -------------------------- | -------------- |
| `counter.lynx.bundle`  | `counter__main-thread` exports `create`             | Empty entry                | `counter:CSS`  |
| `greeting.lynx.bundle` | `greeting__main-thread` binds the runtime per mount | Counts letters in the name | `greeting:CSS` |
| `math.lynx.bundle`     | `math__main-thread` exports `create` and `add`      | `math` exports `multiply`  | `math:CSS`     |
| `label.lynx.bundle`    | `label__main-thread` exports `create`               | Handles uppercase requests | `label:CSS`    |

The label can participate in the host's first frame if its synchronous load
succeeds within the wait budget. A timeout continues asynchronously. The math
Island displays the sum (13) when its main script is available, then requests
the product (42) when its background listener is ready. Resource URLs have no
loading-mode query. The runtime adopts styles for each external Island.
Inline format styles use the host CSS pipeline.

To rebuild external resources, run
`pnpm --filter @lynx-js/example-lynxml-external dev:resources` alongside the host
`dev` command. Changes to the inline format resource are watched by the host
build itself. Reload the host after editing a resource. Production output contains
`host.lynx.bundle`, `counter.lynx.bundle`, `greeting.frame.lynxml`, `greeting.lynx.bundle`, `math.lynx.bundle` and `label.lynx.bundle`.
Format stays inside the host bundle.

## Compare a frame and an Island

In **One XML, two renderers**, tap **Change name**. Both greetings switch
between `Hello, Lynx! · BTS 4 letters` and `Hello, World! · BTS 5 letters`.
Both use [greeting.lynxml](./xml/greeting.lynxml).

- The native `<frame>` loads `greeting.frame.lynxml` and receives `data={{ name }}`.
  The [host build](./rsbuild.config.js) uses `compileLynxXMLPage` to generate
  page creation code for hosts that do not support `<page>` yet.
  Use a host with native LynXML and external script support and network access to unpkg.
- The `<Island>` loads the compiled `greeting.lynx.bundle` and receives
  `props={{ name }}`. The default `pluginIslands()` recognizes both runtime
  URLs and supplies a separate runtime per mount.

The main thread renders the greeting immediately and sends the name to the
background thread. When the reply arrives, the main thread appends the letter
count only if the name still matches. Both renderers use the same scripts.

## Inspect the compiled counter

Open the [counter source](./xml/counter.lynxml) and the [host](./src/App.jsx).
Tap **+1** in the first card. The host passes the new count as a prop, and
`update` changes the same raw text node that `render` appended to the label.

Run `pnpm --filter @lynx-js/example-lynxml-external dev:resources` from the
repository root. Inspect the generated JavaScript in
`dist-external-bundle/counter/.lynx/counter/counter__main-thread.js` under
this example. The production bundle normally stores main-thread bytecode.

The main module exports only `create()`. Each call returns a renderer with
its own root view. The compiled renderer appends that view to the container,
then calls the authored `render` with `context.root` pointing at it. The
counter uses `__GetChildren(root)[0]` to find its label without an ID.
Subsequent count changes call `update` on the same instance.

On disposal the compiled renderer removes the view if it is still attached to
the original container. This also runs after a failed mount or a throwing
user cleanup. A static `<page>` can omit the main script entirely.

## LynXML script syntax

The [label entry](./xml/label.lynxml) calls `registerIsland(factory)` in its
main script when `__ISLAND__` is true. The Rslib configuration applies
`pluginIslands()` from `@lynx-js/islands/rsbuild` to all four external bundles,
and the host Rsbuild configuration applies `pluginIslands({ inline })` to the
inline format entry. The plugin defines the `__ISLAND__` boolean flag at build
time for both threads.

The host calls the factory for each mounted instance. The label renders its
title immediately, then requests an uppercase copy from the background thread
in `onBackgroundReady`. Each instance uses its own reply event and a revision
number so replies cannot cross instances or overwrite a newer update. The
[format entry](./xml/format.lynxml) and [math entry](./xml/math.lynxml) expose
their factories through `module.exports.create` (with `math` also exporting
`add` and `multiply`) and notify the host via `context.emit` from `render`:
`format` uses one-way emission with host state flowing back via `update(props)`,
while `math` reads the Promise returned by `context.emit` to receive the host's
async `onEvent` return value. Their background scripts stay completely decoupled
from host events.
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

### Open the standalone counter

Open `http://localhost:3487/counter.lynxml` on hosts that support declarative
pages. The preview uses the existing native page as `root` and shows
`Count: 0`. The **+1** button belongs to the ReactLynx host.

For script-only Explorer builds, run the following from the repository root
after starting the dev server. It serves the generated preview from the counter
output directory. Keep building the Island from the original XML.

```sh
node packages/lynx-xml/bin/lynxml.mjs build --target lynx \
  examples/lynxml-external/xml/counter.lynxml \
  -o examples/lynxml-external/dist-external-bundle/counter/counter.preview.lynxml
adb shell am start -W -n com.lynx.explorer/.LynxViewShellActivity \
  --es lynx_initial_url "http://localhost:3487/counter.preview.lynxml"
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
prebuilt `@lynx-js/lynx-runtime/iife/mts` script for lifecycle and flushing,
and supplies a preview `context.emit` that resolves to `undefined` (or to an
optional preview handler's return value), so the renderer runs unchanged.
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

For a production build, run `pnpm turbo build` from the repository root
and serve `examples/lynxml-external/dist` on the selected port.
The ReactLynx host uses `source.define` to inject the math bundle URL.
The default uses `localhost` and `PORT` for `adb reverse`. Set
`LYNXML_MATH_BUNDLE_URL` before building or starting the dev server to load
the math resource from another server or directory.
