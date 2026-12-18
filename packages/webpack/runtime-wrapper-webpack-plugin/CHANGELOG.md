# @lynx-js/runtime-wrapper-webpack-plugin

## 0.2.7

### Patch Changes

- Updated dependencies [[`1563c98`](https://github.com/lynx-family/lynx-stack/commit/1563c98d41851006849e2eb443f2a21cd7318794)]:
  - @lynx-js/webpack-runtime-globals@0.0.10

## 0.2.6

### Patch Changes

- Updated dependencies [[`7336d1e`](https://github.com/lynx-family/lynx-stack/commit/7336d1e5459ef3e46feafd597848e40a02d9a98d)]:
  - @lynx-js/webpack-runtime-globals@0.0.9

## 0.2.5

### Patch Changes

- Support `@lynx-js/react@0.129.0`, `@lynx-js/react-webpack-plugin@0.14.0`, and `@lynx-js/react-rsbuild-plugin@0.22.0`. ([#4026](https://github.com/lynx-family/lynx-stack/pull/4026))

## 0.2.4

### Patch Changes

- Skip the background runtime wrapper on any asset marked `lynx:main-thread` instead of matching filenames, and mark the main-thread assets of an external bundle by the layer of their modules, so a main-thread entry an external bundle names itself is no longer wrapped. ([#3751](https://github.com/lynx-family/lynx-stack/pull/3751))
- Updated dependencies [[`76126fc`](https://github.com/lynx-family/lynx-stack/commit/76126fcad0f16e649c372d22c013e90ad88640df)]:
  - @lynx-js/webpack-runtime-globals@0.0.8

## 0.2.3

### Patch Changes

- Prefer `globalThis` when resolving the global object in runtime wrappers. ([#3003](https://github.com/lynx-family/lynx-stack/pull/3003))

## 0.2.2

### Patch Changes

- Updated dependencies [[`fec4237`](https://github.com/lynx-family/lynx-stack/commit/fec4237b2257455a40a68f33864fb713c147f7d4)]:
  - @lynx-js/webpack-runtime-globals@0.0.7

## 0.2.1

### Patch Changes

- fix(debug-metadata): register the background-thread release inside the bundle wrapper, keeping the legacy source-map release authoritative during the transition ([#2891](https://github.com/lynx-family/lynx-stack/pull/2891))

## 0.2.0

### Minor Changes

- **BREAKING CHANGE** ([#2803](https://github.com/lynx-family/lynx-stack/pull/2803))

  Drop webpack support — the plugins now target Rspack only. All public types come from `@rspack/core` instead of `webpack` (e.g. `Compiler`, `Compilation`, `LoaderContext`), and the `webpack` dependency is removed.

## 0.1.3

### Patch Changes

- Updated dependencies [[`aaca8f9`](https://github.com/lynx-family/lynx-stack/commit/aaca8f91d177061c7b0430cc5cb21a3602897534)]:
  - @lynx-js/webpack-runtime-globals@0.0.6

## 0.1.2

### Patch Changes

- Wrap with IIFE when `output.iife: false` to avoid naming conflict. ([#1176](https://github.com/lynx-family/lynx-stack/pull/1176))

## 0.1.1

### Patch Changes

- Fix `requestAnimationFrame` is not working. ([#1021](https://github.com/lynx-family/lynx-stack/pull/1021))

## 0.1.0

### Minor Changes

- Add parameter forwarding for Browser Object Model (BOM) APIs. ([#787](https://github.com/lynx-family/lynx-stack/pull/787))

  This allows direct access to APIs like `fetch`, `requestAnimationFrame`.

## 0.0.10

### Patch Changes

- feat: add `experimental_isLazyBundle` option, it will disable lynxChunkEntries for standalone lazy bundle ([#653](https://github.com/lynx-family/lynx-stack/pull/653))

## 0.0.9

### Patch Changes

- Add `window` variable to callback argument in `background.js` and the `window` is `undefined` in Lynx. Sometimes it's useful to distinguish between Lynx and the Web. ([#248](https://github.com/lynx-family/lynx-stack/pull/248))

  ```js
  define('background.js', (..., window) => {
    console.log(window); // `undefined` in Lynx
  })
  ```

## 0.0.8

### Patch Changes

- Support NPM provenance. ([#30](https://github.com/lynx-family/lynx-stack/pull/30))

- Updated dependencies [[`c617453`](https://github.com/lynx-family/lynx-stack/commit/c617453aea967aba702967deb2916b5c883f03bb)]:
  - @lynx-js/webpack-runtime-globals@0.0.5

## 0.0.7

### Patch Changes

- 1abf8f0: Set the default `targetSdkVersion` to 3.2.

## 0.0.6

### Patch Changes

- 26258c7: Shim `fetch` using `lynx.fetch`.

## 0.0.5

### Patch Changes

- Updated dependencies [3bf5830]
  - @lynx-js/webpack-runtime-globals@0.0.4

## 0.0.4

### Patch Changes

- 649b978: Add `globDynamicComponentEntry` for background script.

  |             |     Before      |     After      |
  | :---------: | :-------------: | :------------: |
  | Main Bundle | defined(global) | Defined(local) |
  | Lazy Bundle | defined(global) | Defined(local) |

- f5913e5: Inject `RuntimeGlobals.lynxChunkEntries` to ensure getting correct entryName in lazy bundles.
- Updated dependencies [f5913e5]
  - @lynx-js/webpack-runtime-globals@0.0.3

## 0.0.3

### Patch Changes

- be5d731: Override `Promise` using `lynx.Promise`.
- 3fae00a: Add `injectVars` option.
