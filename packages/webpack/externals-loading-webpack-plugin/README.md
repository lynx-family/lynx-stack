<h2 align="center">@lynx-js/externals-loading-webpack-plugin</h2>

A webpack plugin to support loading externals in Lynx.

## When to use this package

Most applications should use
`@lynx-js/external-bundle-rsbuild-plugin`, which expands presets and handles
development serving and build-time asset emission.

Use `@lynx-js/externals-loading-webpack-plugin` directly only when you need the
low-level webpack/Rspack runtime integration.

External bundles are fetched and their sections evaluated on the first import in
every loading mode. Configuring an external does not fetch it until it is used.
Static imports in the entry still trigger loading during startup. Synchronous
externals fetch and wait on first import; asynchronous externals return a Promise.
This preserves module initialization order,
including initializing a page's worklet runtime before importing a legacy
component external. Synchronous exports and asynchronous loading Promises are
cached on first access; host-provided exports are preserved. Repeated access does
not execute the section again, including while an asynchronous load is pending.
This does not serialize asynchronous sibling modules: if an initializer awaits
another module, consumers must explicitly depend on its completion.

## Usage

```ts
import { ExternalsLoadingPlugin } from '@lynx-js/externals-loading-webpack-plugin';

export default {
  plugins: [
    new ExternalsLoadingPlugin({
      backgroundLayer: 'BACKGROUND_LAYER',
      mainThreadLayer: 'MAIN_THREAD_LAYER',
      externals: {
        './App.js': {
          libraryName: './App.js',
          bundlePath: 'comp-lib.lynx.bundle',
          background: { sectionPath: './App.js' },
          mainThread: { sectionPath: './App.js__main-thread' },
          async: true,
        },
        '@lynx-js/react': {
          libraryName: ['ReactLynx', 'React'],
          bundlePath: 'react.lynx.bundle',
          background: { sectionPath: 'ReactLynx' },
          mainThread: { sectionPath: 'ReactLynx__main-thread' },
          async: false,
        },
      },
    }),
  ],
};
```

### `bundlePath` vs `url`

- `bundlePath` is preferred for bundles that should resolve from the runtime
  public path.
- `url` is only needed when the external bundle is hosted outside the current
  build output.

### Runtime loading selection

`async` also accepts a standalone callback, for example
`async: ({ systemInfo }) => ['Harmony', 'web'].includes(String(systemInfo['platform']))`.
It runs in the generated runtime with `SystemInfo` (falling back to
`lynx.SystemInfo` or `{}`). The callback must return a boolean synchronously and
cannot capture build-time imports or variables. Use an arrow or function
expression. Callback externals always use promise module semantics, including
when synchronous loading is selected. Boolean options retain their behavior.

## Runtime URLs

The `url` option also accepts a standalone function returning a
string or `Promise<string>`. It runs on first import in the consuming thread, so
the host can provide the address after startup. The function is serialized and
must not capture build-time variables. A synchronous resolver preserves the native
`fetchBundle` handler, including `wait()` for synchronous external loading. A
resolver returning a Promise requires asynchronous loading.

## Custom loader

Set `loader` to the path of a module, relative to `compiler.context`, to pick
the bundle URL. The module default-exports a function that receives `{ url }`,
the URL resolved from `url` or `publicPath + bundlePath`, and returns the URL to
fetch the bundle from: a string, or a Promise of one for an asynchronous
external. Fetching, retries and section evaluation stay built in. The loader is
called before each fetch, including every retry, so it can fall back to another
host. It is bundled into the app, so unlike `url` callbacks it can import
modules and use build-time configuration:

```js
// external-loader.js
const cdn = process.env.EXTERNALS_CDN;

export default function loader(req) {
  return req.url.replace('https://cdn-a.example', cdn);
}
```
