# @lynx-js/react-rsbuild-plugin

## 0.22.11

### Patch Changes

- Keep the main-thread code of a lazy component built with `engineVersion` 3.9 or later on web. `lynx.loadScript('main-thread', { bundleName })` returned `{}` instead of the function of the lazy bundle, and in a development build it did not find the section, so the main-thread snapshots of the component were never registered. ([#4693](https://github.com/lynx-family/lynx-stack/pull/4693))
- Updated dependencies []:
  - @lynx-js/template-webpack-plugin@0.17.2
  - @lynx-js/react-alias-rsbuild-plugin@0.22.11
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/react-refresh-webpack-plugin@0.4.7
  - @lynx-js/react-webpack-plugin@0.15.6
  - @lynx-js/rsbuild-plugin@0.4.1
  - @lynx-js/css-extract-webpack-plugin@0.11.3

## 0.22.10

### Patch Changes

- Updated dependencies [[`b77bf08`](https://github.com/lynx-family/lynx-stack/commit/b77bf087a4a9385d9c1823ea867a3183b954e366), [`383dd3b`](https://github.com/lynx-family/lynx-stack/commit/383dd3bf133910fe30597223c20d1aeadcaf60d8), [`4235a73`](https://github.com/lynx-family/lynx-stack/commit/4235a733f740adf923271702e8e6b30295d4983d), [`c3a9e97`](https://github.com/lynx-family/lynx-stack/commit/c3a9e97cbf74737b448025e2cb947beb9a243aea)]:
  - @lynx-js/template-webpack-plugin@0.17.1
  - @lynx-js/rsbuild-plugin@0.4.0
  - @lynx-js/react-alias-rsbuild-plugin@0.22.10
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/react-refresh-webpack-plugin@0.4.7
  - @lynx-js/react-webpack-plugin@0.15.6
  - @lynx-js/css-extract-webpack-plugin@0.11.3

## 0.22.9

### Patch Changes

- Updated dependencies [[`3c1e0fe`](https://github.com/lynx-family/lynx-stack/commit/3c1e0fe781e76fde8064abeb606495ad906b21eb), [`890be25`](https://github.com/lynx-family/lynx-stack/commit/890be25c4f0ecfde23cab5fe34fee414b708525a), [`00c691f`](https://github.com/lynx-family/lynx-stack/commit/00c691f07494554848aa12e9f5e2c7926b49e308), [`0682e07`](https://github.com/lynx-family/lynx-stack/commit/0682e070e94cfcbd48a895dc2bb77f2bc0a2a0c2), [`640115d`](https://github.com/lynx-family/lynx-stack/commit/640115deb3db9508f4f1dd0b7955d9282292cdcb), [`8914de8`](https://github.com/lynx-family/lynx-stack/commit/8914de8f40549bae5587e8e1ed0095a3878c0995), [`de74310`](https://github.com/lynx-family/lynx-stack/commit/de743105278bf532b70c98be0983a566de4ccafe), [`640115d`](https://github.com/lynx-family/lynx-stack/commit/640115deb3db9508f4f1dd0b7955d9282292cdcb)]:
  - @lynx-js/react-webpack-plugin@0.15.6
  - @lynx-js/template-webpack-plugin@0.17.0
  - @lynx-js/rsbuild-plugin@0.3.3
  - @lynx-js/css-extract-webpack-plugin@0.11.3
  - @lynx-js/react-alias-rsbuild-plugin@0.22.9
  - @lynx-js/react-refresh-webpack-plugin@0.4.7
  - @lynx-js/runtime-config-webpack-plugin@0.0.4
  - @lynx-js/runtime-wrapper-webpack-plugin@0.2.7
  - @lynx-js/use-sync-external-store@1.5.0

## 0.22.8

### Patch Changes

- Updated dependencies [[`d3dc35d`](https://github.com/lynx-family/lynx-stack/commit/d3dc35d3d0f63a457206d8f3e8b1debce2562110), [`461c02a`](https://github.com/lynx-family/lynx-stack/commit/461c02ad31db029fa9387f865cba39e5a2ef5aeb), [`122a95a`](https://github.com/lynx-family/lynx-stack/commit/122a95aeb763df3eed48da4eff0f0f3334ed6374)]:
  - @lynx-js/rsbuild-plugin@0.3.2
  - @lynx-js/template-webpack-plugin@0.16.13
  - @lynx-js/css-extract-webpack-plugin@0.11.2
  - @lynx-js/react-webpack-plugin@0.15.5
  - @lynx-js/react-alias-rsbuild-plugin@0.22.8

## 0.22.7

### Patch Changes

- Allow ReactLynx 0.130 in peer dependency ranges while retaining support for previously accepted releases. ([#4489](https://github.com/lynx-family/lynx-stack/pull/4489))
- Updated dependencies [[`dfde278`](https://github.com/lynx-family/lynx-stack/commit/dfde278d567c2f7752b46cf3fcc227c9c007bd08), [`9628b4e`](https://github.com/lynx-family/lynx-stack/commit/9628b4e0930f129ed813fcfbf1462d70fe9b9e90)]:
  - @lynx-js/react-alias-rsbuild-plugin@0.22.7
  - @lynx-js/react-webpack-plugin@0.15.5
  - @lynx-js/rsbuild-plugin@0.3.1
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/react-refresh-webpack-plugin@0.4.7
  - @lynx-js/template-webpack-plugin@0.16.12
  - @lynx-js/css-extract-webpack-plugin@0.11.2

## 0.22.6

### Patch Changes

- Support the normalized `{ enable, format }` object form of `output.filenameHash` in `getHash()` for compatibility with `@rsbuild/core` >= 2.3.8. ([#4497](https://github.com/lynx-family/lynx-stack/pull/4497))

- Reuse CSS preprocessor (`sass-loader`, `less-loader`, `stylus-loader`) results across the main-thread and background layers within each compilation, replaying `@use`, `@import`, and resolver dependencies so HMR updates both layers when shared variables change. ([#4477](https://github.com/lynx-family/lynx-stack/pull/4477))
- Updated dependencies [[`7db23a2`](https://github.com/lynx-family/lynx-stack/commit/7db23a281cd18a2d1f7e91527bd6b1cacf9c02bd), [`740646d`](https://github.com/lynx-family/lynx-stack/commit/740646df22493f9a78c0929ff4113c176274098f), [`b97866d`](https://github.com/lynx-family/lynx-stack/commit/b97866d3bc9874360f8a557d5a86f28c5507c2db), [`3676a2b`](https://github.com/lynx-family/lynx-stack/commit/3676a2bce22baca2c4860930a6cbf52398aa9ddd), [`ebb0529`](https://github.com/lynx-family/lynx-stack/commit/ebb05295d7300e9e22b7338d406a3262c20acf12), [`26b1129`](https://github.com/lynx-family/lynx-stack/commit/26b1129d76e4da997473a03665c1b6532032c284)]:
  - @lynx-js/react-webpack-plugin@0.15.4
  - @lynx-js/rsbuild-plugin@0.3.0
  - @lynx-js/react-alias-rsbuild-plugin@0.22.6
  - @lynx-js/react-refresh-webpack-plugin@0.4.7
  - @lynx-js/template-webpack-plugin@0.16.11
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/css-extract-webpack-plugin@0.11.2

## 0.22.5

### Patch Changes

- Align Element Template runtime aliases and compiler-injected entry specifiers across `@lynx-js/react`, `@lynx-js/react-alias-rsbuild-plugin`, `@lynx-js/react-rsbuild-plugin`, and `@lynx-js/react-webpack-plugin`: ([#4419](https://github.com/lynx-family/lynx-stack/pull/4419))

  - Export `./element-template/experimental/lazy/import` from `@lynx-js/react` (with fallback to `runtime/lazy/element-template-import.js` on older peers).
  - Alias `@lynx-js/react/lepus$` and `@lynx-js/react/element-template/jsx-(dev-)runtime$` consistently across layers and read `lazy`/`elementTemplate` options lazily during `modifyBundlerChain`.
  - Route Element Template `compat`, `worklet`, `dynamicImport`, `Defines`, and testing-loader `jsxImportSource` to explicit Element Template runtime entries.
- Keep `loadScript` exports reuse disabled when opting into entry re-evaluation on reload. This prevents older hosts from using another template's cached exports on the initial load. ([#4424](https://github.com/lynx-family/lynx-stack/pull/4424))
- Updated dependencies [[`0bc72b7`](https://github.com/lynx-family/lynx-stack/commit/0bc72b732eb417d747010b48193d51736ffbae8f), [`13b405d`](https://github.com/lynx-family/lynx-stack/commit/13b405d9ff13d01171879f55d9a757ae99dcee56), [`04df63c`](https://github.com/lynx-family/lynx-stack/commit/04df63cde670db0399e8628fa58438855b36d628)]:
  - @lynx-js/react-alias-rsbuild-plugin@0.22.5
  - @lynx-js/react-webpack-plugin@0.15.3
  - @lynx-js/template-webpack-plugin@0.16.10
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/react-refresh-webpack-plugin@0.4.7
  - @lynx-js/css-extract-webpack-plugin@0.11.2
  - @lynx-js/rsbuild-plugin@0.2.1

## 0.22.4

### Patch Changes

- Add `@lynx-js/rspeedy` `^0.19.0` to the peer dependency range. ([#4041](https://github.com/lynx-family/lynx-stack/pull/4041))
- Updated dependencies [[`48baa42`](https://github.com/lynx-family/lynx-stack/commit/48baa42d6483b4e2877e607301d8be51484aaf61), [`7af903b`](https://github.com/lynx-family/lynx-stack/commit/7af903b087335b5ff07e30ecee6368651827373b), [`9eda4ad`](https://github.com/lynx-family/lynx-stack/commit/9eda4ade2617354a659f43aa0490d8bc9fd526c5), [`7af903b`](https://github.com/lynx-family/lynx-stack/commit/7af903b087335b5ff07e30ecee6368651827373b), [`7af903b`](https://github.com/lynx-family/lynx-stack/commit/7af903b087335b5ff07e30ecee6368651827373b), [`a15eef3`](https://github.com/lynx-family/lynx-stack/commit/a15eef3aafec495999f65f95d27c55a545bd44c1)]:
  - @lynx-js/react-refresh-webpack-plugin@0.4.7
  - @lynx-js/template-webpack-plugin@0.16.9
  - @lynx-js/react-webpack-plugin@0.15.2
  - @lynx-js/react-alias-rsbuild-plugin@0.22.4
  - @lynx-js/rsbuild-plugin@0.2.0
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/css-extract-webpack-plugin@0.11.2

## 0.22.3

### Patch Changes

- Support opt-in Rsbuild polyfills for Lynx builds. Install `core-js` in the application and set `output.polyfill` to `usage` or `entry` to enable them. ([#4257](https://github.com/lynx-family/lynx-stack/pull/4257))
- Updated dependencies [[`3ff5a02`](https://github.com/lynx-family/lynx-stack/commit/3ff5a0282f904f44fb1425e051a1251feeb87255)]:
  - @lynx-js/rsbuild-plugin@0.1.9
  - @lynx-js/react-alias-rsbuild-plugin@0.22.3
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/react-refresh-webpack-plugin@0.4.6
  - @lynx-js/react-webpack-plugin@0.15.1
  - @lynx-js/template-webpack-plugin@0.16.8
  - @lynx-js/css-extract-webpack-plugin@0.11.2

## 0.22.2

### Patch Changes

- Read GlobalProps mode from the host page's runtime configuration so lazy and external bundles use the host's mode. Preserve the `__GLOBAL_PROPS_MODE__` definition for historical consumers and retain the existing `globalPropsMode` build option. Hosts must inject the runtime mode to enable event mode in the new runtime. ([#4300](https://github.com/lynx-family/lynx-stack/pull/4300))
- Updated dependencies [[`7813f88`](https://github.com/lynx-family/lynx-stack/commit/7813f88fa2699abd239fb699e9500ae530c6e44e), [`a5159b3`](https://github.com/lynx-family/lynx-stack/commit/a5159b333471d821daf2c1707a0cffd4411bc301), [`018ad6c`](https://github.com/lynx-family/lynx-stack/commit/018ad6c894b8eaf450db40b2b4c08157a4a0a902)]:
  - @lynx-js/react-webpack-plugin@0.15.1
  - @lynx-js/css-extract-webpack-plugin@0.11.2
  - @lynx-js/template-webpack-plugin@0.16.7
  - @lynx-js/runtime-config-webpack-plugin@0.0.3
  - @lynx-js/react-alias-rsbuild-plugin@0.22.2
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/react-refresh-webpack-plugin@0.4.6
  - @lynx-js/rsbuild-plugin@0.1.8

## 0.22.1

### Patch Changes

- Support Main Thread Function HMR in native ReactLynx development builds. Apply main-thread updates through native bundle loading before releasing background Fast Refresh, and refresh worklet owners when their main-thread dependencies change. Reload once if either runtime fails or times out, and preserve runtime version coordination when the development connection reconnects. ([#4179](https://github.com/lynx-family/lynx-stack/pull/4179))

  Accept ordinary Snapshot component and helper updates at their actual main-thread entry roots, preserving explicit HMR handlers and declines. Keep a stable main-thread registration module so the first background-only worklet added during development is registered before Fast Refresh resumes.

  Allow up to ten seconds for matching main-thread completion before timeout recovery.

  Load background HMR updates through the same Native bundle adapter, preserve the SDK runtime wrapper in per-chunk sections, and retain the original background loader on hosts without Native app-scope initialization.
- Add the `LynxTemplatePlugin` option to `ReactWebpackPlugin` so React compilation and Native HMR hooks use the template plugin supplied by the build engine. `pluginReactLynx` passes the implementation exposed by `pluginLynx`; direct Rspack integrations keep using the one exported by `@lynx-js/template-webpack-plugin` by default. ([#4279](https://github.com/lynx-family/lynx-stack/pull/4279))
- Updated dependencies [[`7d498ae`](https://github.com/lynx-family/lynx-stack/commit/7d498aece52a20e77abc19e2a4579333861c11da), [`7d498ae`](https://github.com/lynx-family/lynx-stack/commit/7d498aece52a20e77abc19e2a4579333861c11da), [`7336d1e`](https://github.com/lynx-family/lynx-stack/commit/7336d1e5459ef3e46feafd597848e40a02d9a98d), [`7336d1e`](https://github.com/lynx-family/lynx-stack/commit/7336d1e5459ef3e46feafd597848e40a02d9a98d)]:
  - @lynx-js/react-webpack-plugin@0.15.0
  - @lynx-js/react-refresh-webpack-plugin@0.4.6
  - @lynx-js/template-webpack-plugin@0.16.6
  - @lynx-js/react-alias-rsbuild-plugin@0.22.1
  - @lynx-js/runtime-config-webpack-plugin@0.0.2
  - @lynx-js/runtime-wrapper-webpack-plugin@0.2.6
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/css-extract-webpack-plugin@0.11.1
  - @lynx-js/rsbuild-plugin@0.1.7

## 0.22.0

### Minor Changes

- Add the experimental `experimental_reEvalJSOnReload` option. When it is enabled, `reloadTemplate` evaluates the main-thread and background entries again, so module-level state starts over while the native element tree is reused. It is disabled by default. ([#4026](https://github.com/lynx-family/lynx-stack/pull/4026))

  Re-evaluating the background entry requires `reloadCard` from the Lynx client. Without it, the background keeps the existing reload behavior.

### Patch Changes

- Updated dependencies [[`f3a9192`](https://github.com/lynx-family/lynx-stack/commit/f3a91921e53784b8255e5eda230ee8602648499e), [`f3a9192`](https://github.com/lynx-family/lynx-stack/commit/f3a91921e53784b8255e5eda230ee8602648499e), [`90bc7ca`](https://github.com/lynx-family/lynx-stack/commit/90bc7cafae16ace990d013e7eaf0faf45349076a)]:
  - @lynx-js/react-webpack-plugin@0.14.0
  - @lynx-js/react-alias-rsbuild-plugin@0.22.0
  - @lynx-js/template-webpack-plugin@0.16.5
  - @lynx-js/runtime-wrapper-webpack-plugin@0.2.5
  - @lynx-js/react-refresh-webpack-plugin@0.4.5
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/css-extract-webpack-plugin@0.11.1
  - @lynx-js/rsbuild-plugin@0.1.6

## 0.21.0

### Minor Changes

- Deliver the main-thread runtime through named imports from its init entry, including background-only definitions that carry their registration dependencies into the main-thread graph. Runtime code participates in business defines and release processing. Every supported transform supplies semantic runtime requirements, including for definitions injected from background-only modules; watch rebuilds refresh their dependencies and metadata. ([#4066](https://github.com/lynx-family/lynx-stack/pull/4066))

  Upgrade the build plugins and `@lynx-js/react` together. This release requires `@lynx-js/react@^0.128.0`; its runtime and bundled transform use the same module-delivery protocol. The refresh plugin adds support for `@lynx-js/react-webpack-plugin@^0.13.0` while retaining its existing supported versions. Older compiler output is unsupported. The prebuilt worklet-runtime chunk, its package entries, and `loadWorkletRuntime` are removed. Combined lazy chunks share their paired main runtime, and standalone lazy bundles bootstrap themselves.

  The worklet init entry follows `worklet.runtimePkg`: remove a trailing `/internal`, if present, and append `/worklet-runtime/init`. Its `registerWorklet` export uses the existing host registration function when the runtime is already initialized. Default worklet options use `@lynx-js/react/internal` for helpers.

  Testing-library initializes module-delivered worklets on its emulated main thread in Vitest and Rstest.

### Patch Changes

- Add the `@lynx-js/react/worklet-runtime/init` entry and resolve it to the published, unbundled runtime module in normal and lazy builds. The entry uses the existing runtime initialization guard, so loading it again preserves the runtime and its registrations. ([#4065](https://github.com/lynx-family/lynx-stack/pull/4065))

  Existing compiler output continues to use the legacy runtime-loading path.
- Aggregate semantic runtime requirements over final emitted chunk modules, excluding tree-shaken candidates and including concatenated and injected definitions. Expose versioned semantic React compilation results through `Symbol.for('@lynx-js/react/internal:compile-result')`. Consumers can read main-thread programmability requirements from Stats or MultiStats without inspecting filenames. Missing or incompatible compilation results remain unknown rather than becoming an explicit false result. ([#4067](https://github.com/lynx-family/lynx-stack/pull/4067))

  Export the shared `ReactCompileResult` type from both plugin packages and `ReactCompileResultExposureV1` from the Rsbuild plugin. Document how to consume original Stats objects and select a single environment in mixed builds.
- Updated dependencies [[`bdb7471`](https://github.com/lynx-family/lynx-stack/commit/bdb7471ce6e98461b062d1572df766ecccf6bca4), [`89b828a`](https://github.com/lynx-family/lynx-stack/commit/89b828aba5e4eff14d8d2b5c44baecc121856c7d), [`1625472`](https://github.com/lynx-family/lynx-stack/commit/16254726bc1da310e828c7aac796de6edc8ffa3a), [`8efa510`](https://github.com/lynx-family/lynx-stack/commit/8efa51010e03579c9c2d4a9e762aec828436e3e3), [`16b45de`](https://github.com/lynx-family/lynx-stack/commit/16b45defdc76e822086b5207c0c290d51224da0e)]:
  - @lynx-js/react-webpack-plugin@0.13.0
  - @lynx-js/react-alias-rsbuild-plugin@0.21.0
  - @lynx-js/react-refresh-webpack-plugin@0.4.4
  - @lynx-js/template-webpack-plugin@0.16.4
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/css-extract-webpack-plugin@0.11.1
  - @lynx-js/rsbuild-plugin@0.1.5

## 0.20.4

### Patch Changes

- Add typed `MainThreadObject` handles whose target factory is defined by a Main Thread Function, with identity-preserving capture and hydration, runtime-owned reference release, and exact-type handle downcasting for readonly creation-payload access. V1 intentionally exposes no user-land disposal API. Applications import the APIs from `@lynx-js/react`. ([#3788](https://github.com/lynx-family/lynx-stack/pull/3788))

- Preserve MainThreadObject identity in member and nested captures, and support Main Thread object methods with receiver-bound captures. ([#3789](https://github.com/lynx-family/lynx-stack/pull/3789))

- Keep the main-thread chunks of lazy bundles out of `splitChunks`. They no longer carry `__main-thread` in their name since `webpackChunkName` stopped being injected, so they are now detected by their runtime. ([#4104](https://github.com/lynx-family/lynx-stack/pull/4104))
- Updated dependencies [[`9fd8712`](https://github.com/lynx-family/lynx-stack/commit/9fd8712e14c02099b26f04260e8f0487eeb12df9), [`18327c5`](https://github.com/lynx-family/lynx-stack/commit/18327c5af18578b1fb17f92418f8b3f8b5a2c983), [`9484386`](https://github.com/lynx-family/lynx-stack/commit/94843864c1cba3b2408bca45905a1daddc31d49f)]:
  - @lynx-js/css-extract-webpack-plugin@0.11.1
  - @lynx-js/react-webpack-plugin@0.12.1
  - @lynx-js/react-alias-rsbuild-plugin@0.20.4
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/react-refresh-webpack-plugin@0.4.3
  - @lynx-js/template-webpack-plugin@0.16.3
  - @lynx-js/rsbuild-plugin@0.1.4

## 0.20.3

### Patch Changes

- Default `performance.profile` to `true` in `pluginLynx` when `DEBUG` includes `lynx`, `rsbuild`, `rspeedy` or `*`, to align with Rspeedy. ([#3973](https://github.com/lynx-family/lynx-stack/pull/3973))

- Add `@lynx-js/rspeedy` `^0.18.0` to the peer dependency range. ([#3971](https://github.com/lynx-family/lynx-stack/pull/3971))
- Updated dependencies [[`388e50e`](https://github.com/lynx-family/lynx-stack/commit/388e50e42106e5f11751b317b82c0313089b29b2), [`b5241dd`](https://github.com/lynx-family/lynx-stack/commit/b5241dd52770e97cb9bc5f08d9aa3bdbf7be9ce8), [`bb272ef`](https://github.com/lynx-family/lynx-stack/commit/bb272efaea7d3cd757e8d0f86ebe67261715b44e), [`c5809d0`](https://github.com/lynx-family/lynx-stack/commit/c5809d097d6cd3c29ba8a140288fce0846b60b2c), [`4ccff90`](https://github.com/lynx-family/lynx-stack/commit/4ccff90024f05d12eb48d1a8b6303a2a8618270c), [`4ccff90`](https://github.com/lynx-family/lynx-stack/commit/4ccff90024f05d12eb48d1a8b6303a2a8618270c), [`4c453b9`](https://github.com/lynx-family/lynx-stack/commit/4c453b9ed1c58860f96cde9c4e91722f5d145470), [`f5779c6`](https://github.com/lynx-family/lynx-stack/commit/f5779c6364caba15152181baf7205a33b2037870), [`0cea2a3`](https://github.com/lynx-family/lynx-stack/commit/0cea2a3d34cb4dee019f0bc82ba07ef3a664ef23), [`c8a6aaf`](https://github.com/lynx-family/lynx-stack/commit/c8a6aafdde20972252898eae32da0aa385f31d6e), [`8eb5c3a`](https://github.com/lynx-family/lynx-stack/commit/8eb5c3aab2c99fa306313cd2382ec7369e97408e), [`10a10bc`](https://github.com/lynx-family/lynx-stack/commit/10a10bcd73f207482fec3bb79a2f04d7c26086d9)]:
  - @lynx-js/react-webpack-plugin@0.12.0
  - @lynx-js/template-webpack-plugin@0.16.2
  - @lynx-js/react-refresh-webpack-plugin@0.4.3
  - @lynx-js/rsbuild-plugin@0.1.3
  - @lynx-js/react-alias-rsbuild-plugin@0.20.3
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/css-extract-webpack-plugin@0.11.0

## 0.20.2

### Patch Changes

- Upgrade Rsbuild to 2.2.4 and fix CSS rule cloning with its stricter bundler chain types. ([#3885](https://github.com/lynx-family/lynx-stack/pull/3885))
- Updated dependencies [[`4cde2f4`](https://github.com/lynx-family/lynx-stack/commit/4cde2f42601fa58a6936481eb2f486c68ebd3f55), [`c044a0b`](https://github.com/lynx-family/lynx-stack/commit/c044a0b8c581658ed75611503b72d0fbfad3cd7e), [`b900a78`](https://github.com/lynx-family/lynx-stack/commit/b900a78a43914adf2aae60849e2d6433be5eb797), [`9a56957`](https://github.com/lynx-family/lynx-stack/commit/9a5695786d050b395e262e0964747aaa3eae69d7), [`c171d53`](https://github.com/lynx-family/lynx-stack/commit/c171d53a110e64062371357efef290fabf95dd9e), [`9b4693f`](https://github.com/lynx-family/lynx-stack/commit/9b4693f4277bf637fceaeb39022664f49428d4f2), [`958ffb4`](https://github.com/lynx-family/lynx-stack/commit/958ffb4d591f0c3be4affe7ffc2da97c3044c701)]:
  - @lynx-js/rsbuild-plugin@0.1.2
  - @lynx-js/react-webpack-plugin@0.11.4
  - @lynx-js/template-webpack-plugin@0.16.1
  - @lynx-js/react-alias-rsbuild-plugin@0.20.2
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/react-refresh-webpack-plugin@0.4.2
  - @lynx-js/css-extract-webpack-plugin@0.11.0

## 0.20.1

### Patch Changes

- Updated dependencies [[`566c61d`](https://github.com/lynx-family/lynx-stack/commit/566c61d0f53ec6c8fad7a2f63c6fbf652e02b4f8), [`cb0dcab`](https://github.com/lynx-family/lynx-stack/commit/cb0dcabd097f14b13fb298c76da539df5a66ec17)]:
  - @lynx-js/react-webpack-plugin@0.11.3
  - @lynx-js/rsbuild-plugin@0.1.1
  - @lynx-js/react-alias-rsbuild-plugin@0.20.1
  - @lynx-js/react-refresh-webpack-plugin@0.4.2

## 0.20.0

### Minor Changes

- **BREAKING CHANGE**: Require `@lynx-js/rspeedy` `^0.17.0` in the plugins that read the build engine config through `Symbol.for('@lynx-js/rsbuild-plugin:config')`, since the engine that ships with `0.16` does not expose it. The plugins that do not touch the engine keep their existing range and add `^0.17.0` to it. ([#3682](https://github.com/lynx-family/lynx-stack/pull/3682))

### Patch Changes

- Do not apply the Lynx build engine again when `pluginLynx` is registered on an environment rather than globally, which silently replaced the options it was given. ([#3695](https://github.com/lynx-family/lynx-stack/pull/3695))

- Move runtime attribute-name configuration to the page-scoped `lynx` object and ([#3718](https://github.com/lynx-family/lynx-stack/pull/3718))
  inject it from the host compilation through a standalone webpack plugin. Lazy
  and external bundles reuse the host-injected configuration without applying
  the plugin themselves. The runtime-config webpack plugin is published through
  its own DSL-neutral package entry and accepts arbitrary runtime configuration
  keys without depending on ReactLynx. The merged top-level configuration is
  shallow-frozen to prevent accidental mutation after host initialization.
- Accept `DEBUG=lynx` (and `lynx:*`, `lynx:template`) for the Lynx debug output and intermediates. It is the recommended form now that the plugins also run under Rslib and Rsbuild; `DEBUG=rspeedy` keeps working. ([#3735](https://github.com/lynx-family/lynx-stack/pull/3735))

- Honor `splitChunks`, `performance.chunkSplit` and `output.sourceMap` when they are set on an environment. `pluginReactLynx` used to read them from the root of the config only when deciding whether to split chunks and whether to inline sources into source maps. ([#3768](https://github.com/lynx-family/lynx-stack/pull/3768))

- Skip the background runtime wrapper on any asset marked `lynx:main-thread` instead of matching filenames, and mark the main-thread assets of an external bundle by the layer of their modules, so a main-thread entry an external bundle names itself is no longer wrapped. ([#3751](https://github.com/lynx-family/lynx-stack/pull/3751))

- Declare the build host as an optional peer dependency. `@rsbuild/core` covers a plain Rsbuild build, and `@lynx-js/rspeedy` covers an Rspeedy one, so whichever host is installed is version-checked. ([#3678](https://github.com/lynx-family/lynx-stack/pull/3678))

- Add `performance` to the `pluginLynx` options, alongside `output`, and expose it on the config `pluginLynx` provides. Rspeedy maps its `performance.profile` onto it, so a plugin can read the option from the build engine instead of requiring Rspeedy to be the caller. `pluginReactLynx` reads it from there instead of requiring Rspeedy. ([#3691](https://github.com/lynx-family/lynx-stack/pull/3691))

- Honor `output.distPath.intermediate`. The Lynx build engine now resolves the intermediate directory, so the option is no longer ignored by the plugins that emit a Lynx bundle. ([#3676](https://github.com/lynx-family/lynx-stack/pull/3676))

- Accept `@lynx-js/react` 0.126, which ships Preact 11. ([#3450](https://github.com/lynx-family/lynx-stack/pull/3450))

- Apply the Lynx build engine to `rslib` builds: module resolution, SWC transforms, bundler target, output, minification (JS and CSS), source maps and debug metadata now match an application build. The plugins that load or serve a bundle stay off, since `rslib` assembles its own. ([#3696](https://github.com/lynx-family/lynx-stack/pull/3696))

- `pluginReactLynx` registers the encoders and the background runtime wrapper for every caller, and `WebEncodePlugin` routes the custom sections of a bundle without a root into the slots the web runtime reads. `@lynx-js/lynx-bundle-rslib-config` only sets the template plugin and the main-thread wrapper up now. ([#3744](https://github.com/lynx-family/lynx-stack/pull/3744))

- Expose `Symbol.for('LynxTemplatePlugin')` from `pluginLynx` instead of from each DSL plugin, so the plugins that tap the template hooks work with the build engine alone. ([#3675](https://github.com/lynx-family/lynx-stack/pull/3675))

- Skip the built-in `pluginLynx` when one is already applied, so a user who needs to configure the Lynx build engine can apply `pluginLynx` themselves and have their options win. `@lynx-js/rspeedy` becomes an optional peer dependency of `pluginReactLynx` and `pluginQRCode`. ([#3661](https://github.com/lynx-family/lynx-stack/pull/3661))
- Updated dependencies [[`643a52d`](https://github.com/lynx-family/lynx-stack/commit/643a52d9aefb327ca5a090cb052fd9b08cefbba6), [`76126fc`](https://github.com/lynx-family/lynx-stack/commit/76126fcad0f16e649c372d22c013e90ad88640df), [`b854dec`](https://github.com/lynx-family/lynx-stack/commit/b854dec62d48a09f60abc0632ba541bbdffda31f), [`c21cddd`](https://github.com/lynx-family/lynx-stack/commit/c21cddd0b75290330b6891f041db63ee5b28f492), [`f743e12`](https://github.com/lynx-family/lynx-stack/commit/f743e123e058d8f97720b1ce8c4a3d6601c8f7be), [`9bbfe5d`](https://github.com/lynx-family/lynx-stack/commit/9bbfe5d6e5367fbbaacc0129559e7b1d823038ad), [`5637926`](https://github.com/lynx-family/lynx-stack/commit/5637926c579bac5e9b78a02b982b1110cf4421d4), [`cdceffc`](https://github.com/lynx-family/lynx-stack/commit/cdceffc6f3fb9ac7b5ce1f48b7edb53c7788c057), [`6da3e18`](https://github.com/lynx-family/lynx-stack/commit/6da3e189f58637e14318782c176ed5970b59f75d), [`754ed35`](https://github.com/lynx-family/lynx-stack/commit/754ed35f8063c9333b75a7a7bbb264cb19c5cc51), [`5637926`](https://github.com/lynx-family/lynx-stack/commit/5637926c579bac5e9b78a02b982b1110cf4421d4), [`ab041b7`](https://github.com/lynx-family/lynx-stack/commit/ab041b72bc0d93e22f542b5963e221b6bd3f39e8), [`0a52438`](https://github.com/lynx-family/lynx-stack/commit/0a524389500421bb07e6a69366879e453d5d1d09), [`c6f971a`](https://github.com/lynx-family/lynx-stack/commit/c6f971a31fc0c54b98458c01f8c39a0828fe198c), [`0c47383`](https://github.com/lynx-family/lynx-stack/commit/0c4738342365ed4670ec659df5ede683e5aa2529), [`b3c6045`](https://github.com/lynx-family/lynx-stack/commit/b3c604544f84f1c600fb42468b05f7d73c120ad3), [`08a36e3`](https://github.com/lynx-family/lynx-stack/commit/08a36e39a5ba336946335d55a29efba1750e65ad), [`abab087`](https://github.com/lynx-family/lynx-stack/commit/abab087d0a4ce2e993c2417ce7bbf17e585ac972), [`32ba734`](https://github.com/lynx-family/lynx-stack/commit/32ba7347d1733eb4b2e19e95d7b7415ae78e23d2), [`7850e1e`](https://github.com/lynx-family/lynx-stack/commit/7850e1edb6f02ef2d332b756cd6e1a6ae6584368), [`3ab5ba3`](https://github.com/lynx-family/lynx-stack/commit/3ab5ba3fb738c368cfca6b6a5fc8c4ea323de124), [`eaefef6`](https://github.com/lynx-family/lynx-stack/commit/eaefef64d9874a8236d99b8abe17978d803a02da), [`e2ac811`](https://github.com/lynx-family/lynx-stack/commit/e2ac811c48535672bb14e4662f38dbebf0276167), [`0be26e9`](https://github.com/lynx-family/lynx-stack/commit/0be26e91d362041d1b0f568d15828d92f0ed2a6d), [`3d63331`](https://github.com/lynx-family/lynx-stack/commit/3d63331dc861bf3180f975ca54d4e7d9afd5eb70), [`32ba734`](https://github.com/lynx-family/lynx-stack/commit/32ba7347d1733eb4b2e19e95d7b7415ae78e23d2)]:
  - @lynx-js/rsbuild-plugin@0.1.0
  - @lynx-js/react-webpack-plugin@0.11.2
  - @lynx-js/runtime-config-webpack-plugin@0.0.1
  - @lynx-js/template-webpack-plugin@0.16.0
  - @lynx-js/runtime-wrapper-webpack-plugin@0.2.4
  - @lynx-js/react-alias-rsbuild-plugin@0.20.0
  - @lynx-js/css-extract-webpack-plugin@0.11.0
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/react-refresh-webpack-plugin@0.4.2

## 0.19.1

### Patch Changes

- Apply the Lynx build engine automatically when it is not already applied, so `pluginReactLynx` works with plain Rsbuild. ([#3578](https://github.com/lynx-family/lynx-stack/pull/3578))

- Read the bundle filename from the Rsbuild config instead of the Rspeedy API. ([#3570](https://github.com/lynx-family/lynx-stack/pull/3570))

- Emit the Lynx template for callers other than `rslib` and `rstest`. ([#3572](https://github.com/lynx-family/lynx-stack/pull/3572))

- Widen the `@lynx-js/react` peer dependency range to include 0.125. ([#3551](https://github.com/lynx-family/lynx-stack/pull/3551))
- Updated dependencies [[`1d08862`](https://github.com/lynx-family/lynx-stack/commit/1d08862ef9a1883fe98f2b9f7dce59d092d14d68), [`99ed745`](https://github.com/lynx-family/lynx-stack/commit/99ed7451d190cd18a45f78f731141994104a054b), [`0d10b79`](https://github.com/lynx-family/lynx-stack/commit/0d10b796d219e6f661709885d9ff2a4e61f4e65b), [`0d10b79`](https://github.com/lynx-family/lynx-stack/commit/0d10b796d219e6f661709885d9ff2a4e61f4e65b), [`0d10b79`](https://github.com/lynx-family/lynx-stack/commit/0d10b796d219e6f661709885d9ff2a4e61f4e65b), [`0d10b79`](https://github.com/lynx-family/lynx-stack/commit/0d10b796d219e6f661709885d9ff2a4e61f4e65b), [`92b54ed`](https://github.com/lynx-family/lynx-stack/commit/92b54edba5adea2a4ddd355c821ff25205273479), [`37497d5`](https://github.com/lynx-family/lynx-stack/commit/37497d58fe4e0762d687001d61181ec5e0e650b9)]:
  - @lynx-js/react-webpack-plugin@0.11.1
  - @lynx-js/rsbuild-plugin@0.0.3
  - @lynx-js/react-alias-rsbuild-plugin@0.19.1
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/react-refresh-webpack-plugin@0.4.2
  - @lynx-js/css-extract-webpack-plugin@0.10.1
  - @lynx-js/template-webpack-plugin@0.15.2

## 0.19.0

### Minor Changes

- Register the snapshot and worklet definitions collected from the background build on the main thread, so a definition the main-thread bundle dropped no longer fails with `Snapshot not found`. ([#3393](https://github.com/lynx-family/lynx-stack/pull/3393))

### Patch Changes

- Add `compat.transformLegacyEventAttributeNames` to disable legacy event attribute-name conversion independently from other compatibility transforms. ([#3475](https://github.com/lynx-family/lynx-stack/pull/3475))
- Updated dependencies [[`21528f1`](https://github.com/lynx-family/lynx-stack/commit/21528f12c347564c40bc0c15de3df7db5ce85afe), [`f391460`](https://github.com/lynx-family/lynx-stack/commit/f391460d176eb84cb30faa0ca1644be388ce216a), [`c58b6f9`](https://github.com/lynx-family/lynx-stack/commit/c58b6f91cf7084d2585f42e00db3dd699c27ed61), [`6cc9624`](https://github.com/lynx-family/lynx-stack/commit/6cc9624fb54dc7f73b6e68e49e2322b8136d3418), [`328f712`](https://github.com/lynx-family/lynx-stack/commit/328f7125d1881cf438e58aa749f1e554a756b652), [`c58b6f9`](https://github.com/lynx-family/lynx-stack/commit/c58b6f91cf7084d2585f42e00db3dd699c27ed61)]:
  - @lynx-js/react-webpack-plugin@0.11.0
  - @lynx-js/react-alias-rsbuild-plugin@0.19.0
  - @lynx-js/template-webpack-plugin@0.15.1
  - @lynx-js/react-refresh-webpack-plugin@0.4.2
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/css-extract-webpack-plugin@0.10.1

## 0.18.3

### Patch Changes

- Updated dependencies [[`3b36a4e`](https://github.com/lynx-family/lynx-stack/commit/3b36a4eb378b98f335c7212cb5258c6722efeed6), [`43f74b0`](https://github.com/lynx-family/lynx-stack/commit/43f74b01e1d6af7798e79ddd03c0a972d49c3aea), [`3b36a4e`](https://github.com/lynx-family/lynx-stack/commit/3b36a4eb378b98f335c7212cb5258c6722efeed6)]:
  - @lynx-js/css-extract-webpack-plugin@0.10.1
  - @lynx-js/react-webpack-plugin@0.10.3
  - @lynx-js/template-webpack-plugin@0.15.0
  - @lynx-js/react-alias-rsbuild-plugin@0.18.3
  - @lynx-js/react-refresh-webpack-plugin@0.4.1
  - @lynx-js/use-sync-external-store@1.5.0

## 0.18.2

### Patch Changes

- Add the experimental `experimental_transformBuiltinAttributeNames` option for transforming builtin element attribute names. `false` preserves attribute names. `true` transforms `onClick` to `bindtap`, `onCatchTap` to `catchtap`, other `onXXX` event names to `bindxxx`, and remaining camelCase names to dash-case. An object supports serializable custom rules through `mode`, `preserve`, and `rename`. Explicit JSX attributes are transformed during compilation, and spread attributes are transformed at runtime. ([#3274](https://github.com/lynx-family/lynx-stack/pull/3274))

- Updated dependencies [[`4315634`](https://github.com/lynx-family/lynx-stack/commit/43156341e2449e48fd5badd6794937bad7c2b7c3), [`a03e15c`](https://github.com/lynx-family/lynx-stack/commit/a03e15cf157d3451b15987756c14ccd202597481), [`fa2ef9b`](https://github.com/lynx-family/lynx-stack/commit/fa2ef9b6fa2ff9e881a77ff5d80f300950fbca0d), [`7795a43`](https://github.com/lynx-family/lynx-stack/commit/7795a43797ac9daf59e5f18dc978e1596948f94b)]:
  - @lynx-js/template-webpack-plugin@0.14.1
  - @lynx-js/react-webpack-plugin@0.10.2
  - @lynx-js/react-alias-rsbuild-plugin@0.18.2
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/react-refresh-webpack-plugin@0.4.1
  - @lynx-js/css-extract-webpack-plugin@0.10.0

## 0.18.1

### Patch Changes

- Updated dependencies [[`16248b5`](https://github.com/lynx-family/lynx-stack/commit/16248b55b37375402d63d2b53e40e832ab6544c6), [`08dd06a`](https://github.com/lynx-family/lynx-stack/commit/08dd06ae3a812155fa82d8d0356e5b7ae5395155), [`08dd06a`](https://github.com/lynx-family/lynx-stack/commit/08dd06ae3a812155fa82d8d0356e5b7ae5395155), [`811f2b5`](https://github.com/lynx-family/lynx-stack/commit/811f2b5bb40e472b577fed16b9142a3c36bd499f), [`ad2ed20`](https://github.com/lynx-family/lynx-stack/commit/ad2ed20aead82a7d23cd2fdc1dcffb2ef55b5fc3), [`d40a91f`](https://github.com/lynx-family/lynx-stack/commit/d40a91fe38730a5695cd0bcd8f14fcf5623b8d96), [`0d3623b`](https://github.com/lynx-family/lynx-stack/commit/0d3623bae7741223083b2723af87a0d32226d01e), [`f6e4548`](https://github.com/lynx-family/lynx-stack/commit/f6e454896a63c0b15a59c6c7674dc72b38ded5ff)]:
  - @lynx-js/runtime-wrapper-webpack-plugin@0.2.3
  - @lynx-js/template-webpack-plugin@0.14.0
  - @lynx-js/css-extract-webpack-plugin@0.10.0
  - @lynx-js/react-webpack-plugin@0.10.1
  - @lynx-js/react-alias-rsbuild-plugin@0.18.1
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/react-refresh-webpack-plugin@0.4.1

## 0.18.0

### Minor Changes

- Stop injecting `webpackChunkName` into dynamic imports so lazy bundle intermediate files stay inside the output directory. ([#2961](https://github.com/lynx-family/lynx-stack/pull/2961))

  The ReactLynx transform injected `webpackChunkName: "<request>-react__<layer>"`, so a dynamic import resolving above the compiler context (e.g. `import('../../Foo.js')`) leaked `../` into `[name]`/`[id]` and the intermediate js/css/hmr files escaped the output directory. Async chunks now keep rspack's own ids, `__webpack_require__.lynx_aci` maps them by chunk id, and each lazy bundle's intermediate JS and CSS are emitted under `.rspeedy/async/<bundle-name>/<layer>.js` and `<layer>.css` next to its other intermediate outputs (`tasm.json`, `debug-metadata.json`, CSS hot-update files). Explicit `webpackChunkName` comments written by users are still honored and keep the user-controlled `[name]` placement. Main-thread chunks no longer emit CSS hot-update files — CSS only exists on the background thread, and the main-thread HMR runtime receives updates from it.

  These packages release together and must be upgraded together: `@lynx-js/react-webpack-plugin` and `@lynx-js/css-extract-webpack-plugin` require `@lynx-js/template-webpack-plugin` `^0.13.0`, and `@lynx-js/react-rsbuild-plugin` requires `@lynx-js/react` `^0.123.0`.

- Choose the lazy bundle loader from `engineVersion`: use the new `fetchBundle` ([#2584](https://github.com/lynx-family/lynx-stack/pull/2584))
  loader when `engineVersion >= 3.9`, otherwise keep the legacy `QueryComponent`
  loader.

  ```js
  import('./Foo.jsx', { with: { mode: 'sync' | 'async' } })
  ```

  Force a loader regardless of `engineVersion` with the `REACT_LAZY_BUNDLE_FETCHER`
  env var (`FetchBundle` / `QueryComponent`).

- Add `firstScreenSyncTiming: 'manual'` and a new `markFirstScreenSyncReady()` API exported by `@lynx-js/react`. ([#2826](https://github.com/lynx-family/lynx-stack/pull/2826))

  In `'manual'` mode, the main thread holds the UI control after the first screen until the business calls `markFirstScreenSyncReady()`, so the handover timing to the background thread (for hydration) is fully controlled by the user. The API can be called from both threads (a background-thread call is forwarded to the main thread) and takes effect once the first-screen tree has finished rendering.

  ```js
  pluginReactLynx({
    firstScreenSyncTiming: 'manual',
  })
  ```

  ```js
  import { markFirstScreenSyncReady } from '@lynx-js/react'

  markFirstScreenSyncReady()
  ```

### Patch Changes

- Add `compat.legacySlot` to `pluginReactLynx`. When enabled, dynamic children are compiled to the pre-SlotV2 form (JSX `children` + `wrapper` elements + `__DynamicPartChildren`/`__DynamicPartSlot` symbols instead of `$0`/`$1` slot props + `SlotV2`), so the compiled output stays compatible with legacy runtimes without `SlotV2` support (`< 0.120.0`, which shipped the SlotV2 refactor in #1764) — e.g. a standalone lazy bundle consumed by a host App that ships an older runtime. ([#2947](https://github.com/lynx-family/lynx-stack/pull/2947))

  ```js
  import { defineConfig } from '@lynx-js/rspeedy'
  import { pluginReactLynx } from '@lynx-js/react-rsbuild-plugin'

  export default defineConfig({
    plugins: [
      pluginReactLynx({
        compat: {
          legacySlot: true,
        },
      }),
    ],
  })
  ```

  The default (SlotV2) codegen is unchanged, and the runtime keeps supporting both forms.

- Updated dependencies [[`0a5f3f2`](https://github.com/lynx-family/lynx-stack/commit/0a5f3f2347000124eb266ba24459c615a5bc5520), [`983e33d`](https://github.com/lynx-family/lynx-stack/commit/983e33d73d20f6a9558c5662c7b7983ff3a2fa7a), [`1064984`](https://github.com/lynx-family/lynx-stack/commit/1064984d887eb76f880b8ccfeea096c9d787beca), [`a10dbd8`](https://github.com/lynx-family/lynx-stack/commit/a10dbd8939842ca091981e2ec9fabc95b8920f45), [`34318ea`](https://github.com/lynx-family/lynx-stack/commit/34318ea3432b6484a383707458ed9c4ee19e2097), [`fec4237`](https://github.com/lynx-family/lynx-stack/commit/fec4237b2257455a40a68f33864fb713c147f7d4), [`2b5d83a`](https://github.com/lynx-family/lynx-stack/commit/2b5d83a4b8e3c1f5329de9d9fe7539d38e33e420), [`2b5d83a`](https://github.com/lynx-family/lynx-stack/commit/2b5d83a4b8e3c1f5329de9d9fe7539d38e33e420), [`fec4237`](https://github.com/lynx-family/lynx-stack/commit/fec4237b2257455a40a68f33864fb713c147f7d4), [`fec4237`](https://github.com/lynx-family/lynx-stack/commit/fec4237b2257455a40a68f33864fb713c147f7d4), [`fec4237`](https://github.com/lynx-family/lynx-stack/commit/fec4237b2257455a40a68f33864fb713c147f7d4), [`983e33d`](https://github.com/lynx-family/lynx-stack/commit/983e33d73d20f6a9558c5662c7b7983ff3a2fa7a)]:
  - @lynx-js/react-webpack-plugin@0.10.0
  - @lynx-js/react-refresh-webpack-plugin@0.4.1
  - @lynx-js/react-alias-rsbuild-plugin@0.18.0
  - @lynx-js/css-extract-webpack-plugin@0.9.0
  - @lynx-js/template-webpack-plugin@0.13.0
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/runtime-wrapper-webpack-plugin@0.2.2

## 0.17.2

### Patch Changes

- Fix the `web` environment crashing in development because its main thread was bundled with the Rsbuild web HMR runtime. ([#2910](https://github.com/lynx-family/lynx-stack/pull/2910))

  Previously the `web` environment was compiled with `target: 'web'`, which makes Rsbuild inject its own HMR client (`@rsbuild/core/dist/client/hmr.js`). That client drives `__webpack_require__.hmrM`, which is implemented with `lynx.requireModuleAsync` — an API the web main thread does not provide — so hot updates crashed.

  The `web` environment now uses the same target and HMR entry as the `lynx` environment, going through Lynx's own HMR runtime instead of the Rsbuild web one.

- Updated dependencies [[`7a6577a`](https://github.com/lynx-family/lynx-stack/commit/7a6577a5b29db4020cbba22a911f712bafde7e66), [`d18c3e7`](https://github.com/lynx-family/lynx-stack/commit/d18c3e7a3976569ec9ba2a1b4a1e0e6c3ffa1f1d)]:
  - @lynx-js/runtime-wrapper-webpack-plugin@0.2.1
  - @lynx-js/react-alias-rsbuild-plugin@0.17.2
  - @lynx-js/react-webpack-plugin@0.9.5
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/react-refresh-webpack-plugin@0.4.0
  - @lynx-js/template-webpack-plugin@0.12.2
  - @lynx-js/css-extract-webpack-plugin@0.8.0

## 0.17.1

### Patch Changes

- Expose the `Children` API from ReactLynx and freeze the arrays returned by `Children.map`, `Children.forEach`, and `Children.toArray`. ([#2376](https://github.com/lynx-family/lynx-stack/pull/2376))

  Allow `@lynx-js/react` 0.121 and newer in GenUI peer dependency ranges.

- Updated dependencies []:
  - @lynx-js/react-alias-rsbuild-plugin@0.17.1
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/react-refresh-webpack-plugin@0.4.0
  - @lynx-js/react-webpack-plugin@0.9.4
  - @lynx-js/template-webpack-plugin@0.12.1
  - @lynx-js/css-extract-webpack-plugin@0.8.0

## 0.17.0

### Minor Changes

- Lower `let`/`const` to `var` in the build output for faster QuickJS parsing. The SWC `transform-block-scoping` pass is added to both the background and main-thread layers (on top of the existing target baseline), and rspack `output.environment.const` is set to `false` so bundler-generated runtime code also uses `var`. ([#2755](https://github.com/lynx-family/lynx-stack/pull/2755))

- Support a function form for `output.filename.bundle`. ([#2701](https://github.com/lynx-family/lynx-stack/pull/2701))

  `output.filename.bundle` now accepts a function `(context: { lazyBundle: boolean; entryName?: string; platform: string }) => string` in addition to a string. The function is called once for the main bundle (`lazyBundle: false`) and once for the lazy bundles (`lazyBundle: true`), so a single config can control both the main bundle filename and the lazy bundle filename — without a dedicated `lazyBundle` field or a custom plugin.

  ```js
  import { execSync } from 'node:child_process'

  import { defineConfig } from '@lynx-js/rspeedy'

  const gitHash = execSync('git rev-parse --short HEAD').toString().trim()

  export default defineConfig({
    output: {
      filename: {
        bundle: ({ lazyBundle, platform }) =>
          lazyBundle
            ? `my-lazy-bundles/[name].[fullhash]-${gitHash}.bundle`
            : `[name].${platform}.bundle`,
      },
    },
  })
  ```

- Support [Rsbuild v2](https://rsbuild.rs/guide/upgrade/v1-to-v2) and [Rspack v2](https://rspack.rs/guide/migration/rspack_1.x) in the React Rsbuild plugin, including the new CSS and JavaScript rule structure, Rspack-only refresh and CSS extraction plugins, top-level `splitChunks` handling, and Rspeedy profile configuration. ([#2603](https://github.com/lynx-family/lynx-stack/pull/2603))

- Express the SWC compilation baseline through `env` (a high `targets` plus an explicit `include` transform list) instead of `jsc.target`. The emitted build output is unchanged for existing projects. ([#2748](https://github.com/lynx-family/lynx-stack/pull/2748))

  Because `env` and `jsc.target` are mutually exclusive in SWC, `tools.swc.jsc.target` is no longer accepted and now throws a clear error. To downlevel specific syntax, add the corresponding transforms to `tools.swc.env.include` instead — they extend the base/background baseline (the main thread keeps its fixed es2019 baseline, matching the previous `jsc.target` behavior).

### Patch Changes

- Enrich the "Unknown property" validation error of `pluginReactLynx` to point users at `pluginLynxConfig` when they are trying to set a Lynx config. ([#2796](https://github.com/lynx-family/lynx-stack/pull/2796))

- Updated dependencies [[`e0aa6a3`](https://github.com/lynx-family/lynx-stack/commit/e0aa6a3f4fc8ba848a3a41789b3775a46fea24dc), [`409594b`](https://github.com/lynx-family/lynx-stack/commit/409594b9c51bb0c13f01c7d3f16949b27ebfdced), [`e0aa6a3`](https://github.com/lynx-family/lynx-stack/commit/e0aa6a3f4fc8ba848a3a41789b3775a46fea24dc), [`409594b`](https://github.com/lynx-family/lynx-stack/commit/409594b9c51bb0c13f01c7d3f16949b27ebfdced), [`9fffedb`](https://github.com/lynx-family/lynx-stack/commit/9fffedb68422bec3794cd714ced8057845b88eaf), [`d8be1ee`](https://github.com/lynx-family/lynx-stack/commit/d8be1ee6819c6bd43e4251e33ebb91d54aad35fd), [`409594b`](https://github.com/lynx-family/lynx-stack/commit/409594b9c51bb0c13f01c7d3f16949b27ebfdced), [`b839f19`](https://github.com/lynx-family/lynx-stack/commit/b839f1982d5a830ac8f3708435cce0f4b47cb15f), [`ac7d0eb`](https://github.com/lynx-family/lynx-stack/commit/ac7d0eb7b01f7302d5f69c783b0428938679255d), [`409594b`](https://github.com/lynx-family/lynx-stack/commit/409594b9c51bb0c13f01c7d3f16949b27ebfdced)]:
  - @lynx-js/css-extract-webpack-plugin@0.8.0
  - @lynx-js/template-webpack-plugin@0.12.0
  - @lynx-js/react-refresh-webpack-plugin@0.4.0
  - @lynx-js/runtime-wrapper-webpack-plugin@0.2.0
  - @lynx-js/react-webpack-plugin@0.9.4
  - @lynx-js/react-alias-rsbuild-plugin@0.17.0
  - @lynx-js/use-sync-external-store@1.5.0

## 0.16.3

### Patch Changes

- Force CSS minification off when `enableRemoveCSSScope` is set to `false`, overriding the default CSS minify configuration in ReactLynx builds. ([#2641](https://github.com/lynx-family/lynx-stack/pull/2641))

- Updated dependencies [[`11ef105`](https://github.com/lynx-family/lynx-stack/commit/11ef105e3dcc3c08f098360d5a3e0367efe4a9d4)]:
  - @lynx-js/react-webpack-plugin@0.9.3
  - @lynx-js/react-alias-rsbuild-plugin@0.16.3
  - @lynx-js/react-refresh-webpack-plugin@0.3.6
  - @lynx-js/template-webpack-plugin@0.11.2
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/css-extract-webpack-plugin@0.7.1

## 0.16.2

### Patch Changes

- Updated dependencies [[`3e627b3`](https://github.com/lynx-family/lynx-stack/commit/3e627b337ca23d3cd8a41dbbf68568633f046e6d), [`7b8d63c`](https://github.com/lynx-family/lynx-stack/commit/7b8d63c2f996421634095e0fbdd8b5f3251486f9), [`13a0776`](https://github.com/lynx-family/lynx-stack/commit/13a0776fe2c8c7fc86c142f949436dffb78585ee), [`a973c54`](https://github.com/lynx-family/lynx-stack/commit/a973c545cf4f0e907dbf55db83ddb4bca1f48c23), [`353b1b7`](https://github.com/lynx-family/lynx-stack/commit/353b1b7dade99f9ca45ddaebb2e9644100e9e18c)]:
  - @lynx-js/template-webpack-plugin@0.11.1
  - @lynx-js/react-refresh-webpack-plugin@0.3.6
  - @lynx-js/react-alias-rsbuild-plugin@0.16.2
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/react-webpack-plugin@0.9.2
  - @lynx-js/css-extract-webpack-plugin@0.7.1

## 0.16.1

### Patch Changes

- Respect `dev.hmr: false` when installing React Refresh integrations so disabled HMR no longer injects the refresh loader or plugin. ([#2487](https://github.com/lynx-family/lynx-stack/pull/2487))

- Fix stale callback-local references when transforming JSX inside `children={array.map(...)}` prop expressions. ([#2524](https://github.com/lynx-family/lynx-stack/pull/2524))

- Supports @lynx-js/react 0.120.0 ([#1764](https://github.com/lynx-family/lynx-stack/pull/1764))

- Updated dependencies [[`e179680`](https://github.com/lynx-family/lynx-stack/commit/e1796803444ba70efa86609b620c3a753b6694de), [`13655ac`](https://github.com/lynx-family/lynx-stack/commit/13655ac8f156ab887de2f527b34c865574ebe6e6), [`f15494b`](https://github.com/lynx-family/lynx-stack/commit/f15494b3b1231c11facd61bf1e07a43b6df5e07c), [`e179680`](https://github.com/lynx-family/lynx-stack/commit/e1796803444ba70efa86609b620c3a753b6694de), [`e179680`](https://github.com/lynx-family/lynx-stack/commit/e1796803444ba70efa86609b620c3a753b6694de)]:
  - @lynx-js/template-webpack-plugin@0.11.0
  - @lynx-js/css-extract-webpack-plugin@0.7.1
  - @lynx-js/react-webpack-plugin@0.9.2
  - @lynx-js/react-alias-rsbuild-plugin@0.16.1
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/react-refresh-webpack-plugin@0.3.5

## 0.16.0

### Minor Changes

- Simplify hooks for main-thread runtime, which only can run during the first screen. ([#2441](https://github.com/lynx-family/lynx-stack/pull/2441))

### Patch Changes

- Support rstest for testing library using a dedicated testing loader. ([#2328](https://github.com/lynx-family/lynx-stack/pull/2328))

- Fix `environments.lynx.performance.profile` so it overrides the default profile behavior for the current environment. ([#2468](https://github.com/lynx-family/lynx-stack/pull/2468))

- Add `enableUiSourceMap` option to enable UI source map generation and debug-metadata asset emission. ([#2402](https://github.com/lynx-family/lynx-stack/pull/2402))

- Updated dependencies [[`a9f8d05`](https://github.com/lynx-family/lynx-stack/commit/a9f8d0548664ea32ebae2072c13f2cf6fee676eb), [`b1ad1b9`](https://github.com/lynx-family/lynx-stack/commit/b1ad1b98ed8d4635ad89fac42fe2fbb7e8e56c39), [`f6184f3`](https://github.com/lynx-family/lynx-stack/commit/f6184f32c3eb160d16ee852da4955765b5ad1398), [`f6184f3`](https://github.com/lynx-family/lynx-stack/commit/f6184f32c3eb160d16ee852da4955765b5ad1398), [`a9f8d05`](https://github.com/lynx-family/lynx-stack/commit/a9f8d0548664ea32ebae2072c13f2cf6fee676eb), [`f542d9c`](https://github.com/lynx-family/lynx-stack/commit/f542d9c98b376d340443b4683ed0c7707beeb5ad)]:
  - @lynx-js/template-webpack-plugin@0.10.9
  - @lynx-js/react-webpack-plugin@0.9.1
  - @lynx-js/react-alias-rsbuild-plugin@0.16.0
  - @lynx-js/css-extract-webpack-plugin@0.7.0
  - @lynx-js/react-refresh-webpack-plugin@0.3.5
  - @lynx-js/use-sync-external-store@1.5.0

## 0.15.0

### Minor Changes

- Add `removeCall` for shake function calls. Its initial default value matches the hooks that were previously in `removeCallParams`, and `removeCallParams` now defaults to empty. ([#2423](https://github.com/lynx-family/lynx-stack/pull/2423))

  `removeCall` removes matched runtime hook calls entirely, replacing them with `undefined` in expression positions and dropping them in statement positions. `removeCallParams` keeps the existing behavior of preserving the call while stripping its arguments.

### Patch Changes

- Support `@lynx-js/react` 0.118.0. ([#2432](https://github.com/lynx-family/lynx-stack/pull/2432))

- Updated dependencies [[`1f4f117`](https://github.com/lynx-family/lynx-stack/commit/1f4f1171a35a00d2c9f2ae9ecff50be2626ca5bb)]:
  - @lynx-js/react-webpack-plugin@0.9.0
  - @lynx-js/react-alias-rsbuild-plugin@0.15.0
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/react-refresh-webpack-plugin@0.3.5
  - @lynx-js/css-extract-webpack-plugin@0.7.0
  - @lynx-js/template-webpack-plugin@0.10.8

## 0.14.0

### Minor Changes

- feat: support `optimizeBundleSize` option to remove unused code for main-thread and background. ([#2336](https://github.com/lynx-family/lynx-stack/pull/2336))

  - If `optimizeBundleSize` is `true` or `optimizeBundleSize.background` is `true`, `lynx.registerDataProcessors` calls will be marked as pure for the background thread output.
  - If `optimizeBundleSize` is `true` or `optimizeBundleSize.mainThread` is `true`, `NativeModules.call` and `lynx.getJSModule` calls will be marked as pure for the main-thread output.

### Patch Changes

- refactor: remove `modifyWebpackChain` since Rsbuild 2.0 dropped webpack support ([#2397](https://github.com/lynx-family/lynx-stack/pull/2397))

- Updated dependencies [[`9193711`](https://github.com/lynx-family/lynx-stack/commit/919371167f4136f2ee975075d8e73d2986b20a8f)]:
  - @lynx-js/template-webpack-plugin@0.10.7
  - @lynx-js/css-extract-webpack-plugin@0.7.0
  - @lynx-js/react-webpack-plugin@0.8.0
  - @lynx-js/react-alias-rsbuild-plugin@0.14.0
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/react-refresh-webpack-plugin@0.3.5

## 0.13.0

### Minor Changes

- **BREAKING CHANGE**: ([#2319](https://github.com/lynx-family/lynx-stack/pull/2319))

  Change preact package from `@hongzhiyuan/preact` to `@lynx-js/internal-preact`.

  Upgrade preact from [f7693b72](https://github.com/preactjs/preact/commit/f7693b72ecb4a40c66e6e47f54e2d4edc374c9f0) to [55254ef7](https://github.com/preactjs/preact/commit/55254ef7021e563cc1a86fb816058964a1b6a29a), see diffs at [f7693b72...55254ef7](https://github.com/preactjs/preact/compare/f7693b72ecb4a40c66e6e47f54e2d4edc374c9f0...preactjs:preact:55254ef7021e563cc1a86fb816058964a1b6a29a?expand=1).

- feat: add `globalPropsMode` option to `PluginReactLynxOptions` ([#2346](https://github.com/lynx-family/lynx-stack/pull/2346))

  - When configured to `"event"`, `updateGlobalProps` will only trigger a global event and skip the `runWithForce` flow.
  - Defaults to `"reactive"`, which means `updateGlobalProps` will trigger re-render automatically.

### Patch Changes

- Updated dependencies [[`f1129ea`](https://github.com/lynx-family/lynx-stack/commit/f1129ea0a84096354a86bc3436c7b0efc109d768), [`27f1cff`](https://github.com/lynx-family/lynx-stack/commit/27f1cffbea99585b547aff669b8e230533987036), [`ed566f0`](https://github.com/lynx-family/lynx-stack/commit/ed566f0fe6a14ffae59d21bd2c5e5dd2755f28a4), [`402ec2b`](https://github.com/lynx-family/lynx-stack/commit/402ec2b34bce286181493e171f95e6a4257a1907)]:
  - @lynx-js/react-webpack-plugin@0.8.0
  - @lynx-js/react-refresh-webpack-plugin@0.3.5
  - @lynx-js/react-alias-rsbuild-plugin@0.13.0
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/template-webpack-plugin@0.10.6
  - @lynx-js/css-extract-webpack-plugin@0.7.0

## 0.12.10

### Patch Changes

- Support bundle and load css in external bundle ([#2143](https://github.com/lynx-family/lynx-stack/pull/2143))

- Updated dependencies [[`59f2933`](https://github.com/lynx-family/lynx-stack/commit/59f293305342e5bc15efa5292c377179a7046a6b), [`453e006`](https://github.com/lynx-family/lynx-stack/commit/453e006c0e96f580031971b21ae577b8945fe984)]:
  - @lynx-js/template-webpack-plugin@0.10.5
  - @lynx-js/css-extract-webpack-plugin@0.7.0
  - @lynx-js/react-webpack-plugin@0.7.4
  - @lynx-js/react-alias-rsbuild-plugin@0.12.10
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/react-refresh-webpack-plugin@0.3.4

## 0.12.9

### Patch Changes

- Add alias for `use-sync-external-store/with-selector.js` and `use-sync-external-store/shim/with-selector.js` pointing to @lynx-js/use-sync-external-store. ([#2200](https://github.com/lynx-family/lynx-stack/pull/2200))

- Updated dependencies [[`9033e2d`](https://github.com/lynx-family/lynx-stack/commit/9033e2d6c7c0c2405ecbbf73446239dd65b4a177)]:
  - @lynx-js/template-webpack-plugin@0.10.4
  - @lynx-js/react-alias-rsbuild-plugin@0.12.9
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/react-refresh-webpack-plugin@0.3.4
  - @lynx-js/react-webpack-plugin@0.7.4
  - @lynx-js/css-extract-webpack-plugin@0.7.0

## 0.12.8

### Patch Changes

- Updated dependencies [[`4240138`](https://github.com/lynx-family/lynx-stack/commit/424013867a33c44bf1c95f6b0a80a07646ebce2b)]:
  - @lynx-js/react-webpack-plugin@0.7.4
  - @lynx-js/react-alias-rsbuild-plugin@0.12.8
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/react-refresh-webpack-plugin@0.3.4
  - @lynx-js/template-webpack-plugin@0.10.3

## 0.12.7

### Patch Changes

- Updated dependencies [[`92881e7`](https://github.com/lynx-family/lynx-stack/commit/92881e7c5553f755dc52bba526d83757bbb05da8), [`1a5f2a1`](https://github.com/lynx-family/lynx-stack/commit/1a5f2a1fb0489edc57c1f71deba43a763bb3bbee)]:
  - @lynx-js/template-webpack-plugin@0.10.3
  - @lynx-js/css-extract-webpack-plugin@0.7.0
  - @lynx-js/react-webpack-plugin@0.7.3
  - @lynx-js/react-alias-rsbuild-plugin@0.12.7
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/react-refresh-webpack-plugin@0.3.4

## 0.12.6

### Patch Changes

- Support using `pluginReactLynx` in Rslib. ([#2114](https://github.com/lynx-family/lynx-stack/pull/2114))

- Updated dependencies [[`4cd7182`](https://github.com/lynx-family/lynx-stack/commit/4cd71828a073e27ac3a2f5accded53e42e663215)]:
  - @lynx-js/template-webpack-plugin@0.10.2
  - @lynx-js/react-alias-rsbuild-plugin@0.12.6
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/react-refresh-webpack-plugin@0.3.4
  - @lynx-js/react-webpack-plugin@0.7.3
  - @lynx-js/css-extract-webpack-plugin@0.7.0

## 0.12.5

### Patch Changes

- Support reading config from `pluginLynxConfig`. ([#2054](https://github.com/lynx-family/lynx-stack/pull/2054))

- Updated dependencies []:
  - @lynx-js/react-alias-rsbuild-plugin@0.12.5
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/react-refresh-webpack-plugin@0.3.4
  - @lynx-js/react-webpack-plugin@0.7.3

## 0.12.4

### Patch Changes

- ([#2051](https://github.com/lynx-family/lynx-stack/pull/2051))

- Updated dependencies []:
  - @lynx-js/react-alias-rsbuild-plugin@0.12.4
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/react-refresh-webpack-plugin@0.3.4
  - @lynx-js/react-webpack-plugin@0.7.3

## 0.12.3

### Patch Changes

- expose LAYERS via `api.expose` for other rsbuild plugins. ([#2006](https://github.com/lynx-family/lynx-stack/pull/2006))

- Updated dependencies [[`cd89bf9`](https://github.com/lynx-family/lynx-stack/commit/cd89bf9e3fc8ed4658dfb6c983584376416d620f)]:
  - @lynx-js/template-webpack-plugin@0.10.1
  - @lynx-js/react-alias-rsbuild-plugin@0.12.3
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/react-refresh-webpack-plugin@0.3.4
  - @lynx-js/react-webpack-plugin@0.7.3
  - @lynx-js/css-extract-webpack-plugin@0.7.0

## 0.12.2

### Patch Changes

- Support environment variants to enable multiple configurations for the same targets. ([#1969](https://github.com/lynx-family/lynx-stack/pull/1969))

- Updated dependencies []:
  - @lynx-js/react-alias-rsbuild-plugin@0.12.2

## 0.12.1

### Patch Changes

- Avoid injecting hot update runtime when dev.hmr or dev.liveReload is set to false. ([#1980](https://github.com/lynx-family/lynx-stack/pull/1980))

- Updated dependencies [[`553ece1`](https://github.com/lynx-family/lynx-stack/commit/553ece1e025b1f4feae353310c21b2e159f1f03a), [`8cdb69d`](https://github.com/lynx-family/lynx-stack/commit/8cdb69d4b2cc3e9925a2494ee8a889d7af17e2e9), [`8cdb69d`](https://github.com/lynx-family/lynx-stack/commit/8cdb69d4b2cc3e9925a2494ee8a889d7af17e2e9)]:
  - @lynx-js/react-webpack-plugin@0.7.3
  - @lynx-js/css-extract-webpack-plugin@0.7.0
  - @lynx-js/template-webpack-plugin@0.10.0
  - @lynx-js/react-alias-rsbuild-plugin@0.12.1
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/react-refresh-webpack-plugin@0.3.4

## 0.12.0

### Minor Changes

- **BREAKING CHANGE**: Require `@lynx-js/rspeedy` 0.12.0. ([#1951](https://github.com/lynx-family/lynx-stack/pull/1951))

### Patch Changes

- Support Yarn Plug'n'Play. ([#1964](https://github.com/lynx-family/lynx-stack/pull/1964))

- Updated dependencies [[`738d44d`](https://github.com/lynx-family/lynx-stack/commit/738d44d685870d7c3f64a1be7139e8d7af498feb), [`5bbb439`](https://github.com/lynx-family/lynx-stack/commit/5bbb43981580f917f59819cd4ff7972b9737a341), [`3692a16`](https://github.com/lynx-family/lynx-stack/commit/3692a169ae443124de0e9f7a288318f5dfba13b0), [`d2e290b`](https://github.com/lynx-family/lynx-stack/commit/d2e290b67971ead5bedbcc1e34dd7f3bf4a6f5f3), [`738d44d`](https://github.com/lynx-family/lynx-stack/commit/738d44d685870d7c3f64a1be7139e8d7af498feb)]:
  - @lynx-js/react-alias-rsbuild-plugin@0.12.0
  - @lynx-js/css-extract-webpack-plugin@0.6.5
  - @lynx-js/template-webpack-plugin@0.9.2
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/react-refresh-webpack-plugin@0.3.4
  - @lynx-js/react-webpack-plugin@0.7.2

## 0.11.4

### Patch Changes

- When engineVersion is greater than or equal to 3.1, use `__SetAttribute` to set text attribute for text node instead of creating a raw text node. ([#1880](https://github.com/lynx-family/lynx-stack/pull/1880))

- Add `react-compiler-runtime` to `resolve.dedupe`. ([#1269](https://github.com/lynx-family/lynx-stack/pull/1269))

  With this change you can setup [React Compiler](https://react.dev/learn/react-compiler) for ReactLynx by `pluginBabel`:

  ```js
  import { defineConfig } from '@lynx-js/rspeedy'
  import { pluginBabel } from '@rsbuild/plugin-babel'

  export default defineConfig({
    plugins: [
      pluginBabel({
        include: /\.(?:jsx|tsx)$/,
        babelLoaderOptions(opts) {
          opts.plugins?.unshift([
            'babel-plugin-react-compiler',
            // See https://react.dev/reference/react-compiler/configuration for config
            {
              // ReactLynx only supports target to version 17
              target: '17',
            },
          ])
        },
      }),
    ],
  })
  ```

- Updated dependencies [[`e7d186a`](https://github.com/lynx-family/lynx-stack/commit/e7d186a6fcf08fecf18b5ab82b004b955bb1a2b3), [`0d7a4c3`](https://github.com/lynx-family/lynx-stack/commit/0d7a4c3d49d63e30d5f05c372ef99ee5cf2fcadd)]:
  - @lynx-js/react-webpack-plugin@0.7.2
  - @lynx-js/react-alias-rsbuild-plugin@0.11.4
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/react-refresh-webpack-plugin@0.3.4

## 0.11.3

### Patch Changes

- Updated dependencies [[`96545dd`](https://github.com/lynx-family/lynx-stack/commit/96545dd9f966c07aa64437aefc781a9f3e260861)]:
  - @lynx-js/template-webpack-plugin@0.9.1
  - @lynx-js/css-extract-webpack-plugin@0.6.4
  - @lynx-js/react-webpack-plugin@0.7.1
  - @lynx-js/react-alias-rsbuild-plugin@0.11.3

## 0.11.2

### Patch Changes

- Fix using wrong version of `@lynx-js/react/refresh`. ([#1756](https://github.com/lynx-family/lynx-stack/pull/1756))

- Updated dependencies []:
  - @lynx-js/react-alias-rsbuild-plugin@0.11.2
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/react-refresh-webpack-plugin@0.3.4
  - @lynx-js/react-webpack-plugin@0.7.1

## 0.11.1

### Patch Changes

- Updated dependencies [[`19f823a`](https://github.com/lynx-family/lynx-stack/commit/19f823aae4ce6d99c173d28d157b7514ae8453cf)]:
  - @lynx-js/css-extract-webpack-plugin@0.6.4
  - @lynx-js/react-alias-rsbuild-plugin@0.11.1
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/react-refresh-webpack-plugin@0.3.4
  - @lynx-js/react-webpack-plugin@0.7.1

## 0.11.0

### Minor Changes

- **BREAKING CHANGE:** Remove the `enableParallelElement` and `pipelineSchedulerConfig` options. ([#1705](https://github.com/lynx-family/lynx-stack/pull/1705))

  Since the thread element resolution is still in experimental stage and may have stability risks, it will be disabled by default after this change.

- **BREAKING CHANGE**: Remove the `enableICU` option. ([#1800](https://github.com/lynx-family/lynx-stack/pull/1800))

### Patch Changes

- Be compat with `@lynx-js/react` v0.114.0 ([#1781](https://github.com/lynx-family/lynx-stack/pull/1781))

- Updated dependencies [[`24100ab`](https://github.com/lynx-family/lynx-stack/commit/24100ab63302f8f2bc10578c70ac5cceeffe312a), [`24100ab`](https://github.com/lynx-family/lynx-stack/commit/24100ab63302f8f2bc10578c70ac5cceeffe312a), [`d0ef559`](https://github.com/lynx-family/lynx-stack/commit/d0ef559fac383634437880681855923968b4fa65)]:
  - @lynx-js/template-webpack-plugin@0.9.0
  - @lynx-js/react-webpack-plugin@0.7.1
  - @lynx-js/css-extract-webpack-plugin@0.6.3
  - @lynx-js/react-alias-rsbuild-plugin@0.11.0
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/react-refresh-webpack-plugin@0.3.4

## 0.10.14

### Patch Changes

- Fix using wrong version of `@lynx-js/react/worklet-runtime`. ([#1711](https://github.com/lynx-family/lynx-stack/pull/1711))

- Be compat with `@lynx-js/react` v0.113.0 ([#1667](https://github.com/lynx-family/lynx-stack/pull/1667))

- Disable `builtin:lightningcss-loader` for `environments.web`. ([#1732](https://github.com/lynx-family/lynx-stack/pull/1732))

- Updated dependencies [[`5ad38e6`](https://github.com/lynx-family/lynx-stack/commit/5ad38e6b3970a537f13d7f4caf0d765d16b6b322), [`69b3ae0`](https://github.com/lynx-family/lynx-stack/commit/69b3ae031a24161b8513cc804bf6b82c03da6d0c), [`69b3ae0`](https://github.com/lynx-family/lynx-stack/commit/69b3ae031a24161b8513cc804bf6b82c03da6d0c), [`c2f90bd`](https://github.com/lynx-family/lynx-stack/commit/c2f90bdb0ce465702b0b4a46108b16e78678225f)]:
  - @lynx-js/template-webpack-plugin@0.8.6
  - @lynx-js/react-webpack-plugin@0.7.0
  - @lynx-js/react-alias-rsbuild-plugin@0.10.14
  - @lynx-js/css-extract-webpack-plugin@0.6.2
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/react-refresh-webpack-plugin@0.3.4

## 0.10.13

### Patch Changes

- Support using multiple times in different environments. ([#1498](https://github.com/lynx-family/lynx-stack/pull/1498))

- Support caching Lynx native events when chunk splitting is enabled. ([#1370](https://github.com/lynx-family/lynx-stack/pull/1370))

  When `performance.chunkSplit.strategy` is not `all-in-one`, Lynx native events are cached until the BTS chunk is fully loaded and are replayed when that chunk is ready. The `firstScreenSyncTiming` flag will no longer change to `jsReady` anymore.

- Updated dependencies [[`f0d483c`](https://github.com/lynx-family/lynx-stack/commit/f0d483ca2d3e208a618727590061b0babc075737), [`e4d116b`](https://github.com/lynx-family/lynx-stack/commit/e4d116b6e5eaf49ced08c505c99f7e878a58dfb1), [`d33c1d2`](https://github.com/lynx-family/lynx-stack/commit/d33c1d27827f5e1ebc553447dabe5080671de94a)]:
  - @lynx-js/react-alias-rsbuild-plugin@0.10.13
  - @lynx-js/template-webpack-plugin@0.8.5
  - @lynx-js/react-webpack-plugin@0.6.20
  - @lynx-js/runtime-wrapper-webpack-plugin@0.1.3
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/react-refresh-webpack-plugin@0.3.4
  - @lynx-js/css-extract-webpack-plugin@0.6.2

## 0.10.12

### Patch Changes

- `output.inlineScripts` defaults to `false` when chunkSplit strategy is not `'all-in-one'` ([#1504](https://github.com/lynx-family/lynx-stack/pull/1504))

- Updated dependencies [[`51a0b19`](https://github.com/lynx-family/lynx-stack/commit/51a0b19078cb18c13f4f3e2ca4f471aa4ddeaa05), [`b391ef5`](https://github.com/lynx-family/lynx-stack/commit/b391ef5c6dd0a0945e68b38f40807df7e1ef672e)]:
  - @lynx-js/template-webpack-plugin@0.8.4
  - @lynx-js/css-extract-webpack-plugin@0.6.2
  - @lynx-js/react-alias-rsbuild-plugin@0.10.12
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/react-refresh-webpack-plugin@0.3.4
  - @lynx-js/react-webpack-plugin@0.6.19

## 0.10.11

### Patch Changes

- Updated dependencies [[`c8ce6aa`](https://github.com/lynx-family/lynx-stack/commit/c8ce6aa33abf42a7954e1e345b3a36febe76d048)]:
  - @lynx-js/react-alias-rsbuild-plugin@0.10.11
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/react-refresh-webpack-plugin@0.3.4
  - @lynx-js/react-webpack-plugin@0.6.19

## 0.10.10

### Patch Changes

- Updated dependencies [[`e9edca0`](https://github.com/lynx-family/lynx-stack/commit/e9edca0183c172b496f9d23ed17581ce3cb3d21d), [`6f37db2`](https://github.com/lynx-family/lynx-stack/commit/6f37db2bd4438ca60322b60f5144220e8d062074)]:
  - @lynx-js/template-webpack-plugin@0.8.3
  - @lynx-js/css-extract-webpack-plugin@0.6.1
  - @lynx-js/react-webpack-plugin@0.6.19
  - @lynx-js/react-alias-rsbuild-plugin@0.10.10
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/react-refresh-webpack-plugin@0.3.4

## 0.10.9

### Patch Changes

- Be compat with `@lynx-js/react` v0.112.0 ([#1323](https://github.com/lynx-family/lynx-stack/pull/1323))

- Fix not having profile in development by default. ([#1306](https://github.com/lynx-family/lynx-stack/pull/1306))

- Updated dependencies [[`fcafd54`](https://github.com/lynx-family/lynx-stack/commit/fcafd541c535f354476cf439b8ba97b00530aa52), [`fe38de5`](https://github.com/lynx-family/lynx-stack/commit/fe38de505b87b768035e3a833bdf8415dc4023ac), [`7cd5ea2`](https://github.com/lynx-family/lynx-stack/commit/7cd5ea2cebf12aa982ddc048dec4c5c7ed6bc1d6)]:
  - @lynx-js/react-alias-rsbuild-plugin@0.10.9
  - @lynx-js/react-webpack-plugin@0.6.19
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/react-refresh-webpack-plugin@0.3.4

## 0.10.8

### Patch Changes

- Fix "TypeError: cannot read property 'call' of undefined" error during HMR updates. ([#1304](https://github.com/lynx-family/lynx-stack/pull/1304))

- Supports extractStr for large JSON ([#1230](https://github.com/lynx-family/lynx-stack/pull/1230))

- Change `extractStr` to `false` when `performance.chunkSplit.strategy` is not `all-in-one`. ([#1251](https://github.com/lynx-family/lynx-stack/pull/1251))

- Updated dependencies [[`cb7feb6`](https://github.com/lynx-family/lynx-stack/commit/cb7feb6e8cc9f4b83ac3147bd3e5a82059caa06a), [`ec7228f`](https://github.com/lynx-family/lynx-stack/commit/ec7228fadfb917a1f6149aca4775386badae73fa)]:
  - @lynx-js/template-webpack-plugin@0.8.2
  - @lynx-js/react-alias-rsbuild-plugin@0.10.8
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/react-refresh-webpack-plugin@0.3.4
  - @lynx-js/react-webpack-plugin@0.6.18
  - @lynx-js/css-extract-webpack-plugin@0.6.0

## 0.10.7

### Patch Changes

- Support [`experiments.typeReexportsPresence`](https://rspack.rs/config/experiments#experimentstypereexportspresence). ([#1246](https://github.com/lynx-family/lynx-stack/pull/1246))

- Updated dependencies [[`d513dd9`](https://github.com/lynx-family/lynx-stack/commit/d513dd9fb7ee950f36aaaee0d62ede8072f7b031)]:
  - @lynx-js/react-refresh-webpack-plugin@0.3.4
  - @lynx-js/react-alias-rsbuild-plugin@0.10.7
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/react-webpack-plugin@0.6.18

## 0.10.6

### Patch Changes

- Be compat with `@lynx-js/react` v0.111.0 ([#204](https://github.com/lynx-family/lynx-stack/pull/204))

- Updated dependencies [[`99a3557`](https://github.com/lynx-family/lynx-stack/commit/99a355719ad3106d20118dc1ea3abf34ddbdb9ad)]:
  - @lynx-js/react-webpack-plugin@0.6.18
  - @lynx-js/react-alias-rsbuild-plugin@0.10.6
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/react-refresh-webpack-plugin@0.3.3

## 0.10.5

### Patch Changes

- Avoid IIFE in `main-thread.js` to resolve memory leak when using `<list />`. ([#1176](https://github.com/lynx-family/lynx-stack/pull/1176))

- Enable fine-grained control for `output.inlineScripts` ([#883](https://github.com/lynx-family/lynx-stack/pull/883))

  ```ts
  type InlineChunkTestFunction = (params: {
    size: number
    name: string
  }) => boolean

  type InlineChunkTest = RegExp | InlineChunkTestFunction

  type InlineChunkConfig =
    | boolean
    | InlineChunkTest
    | { enable?: boolean | 'auto', test: InlineChunkTest }
  ```

  ```ts
  import { defineConfig } from '@lynx-js/rspeedy'

  export default defineConfig({
    output: {
      inlineScripts: ({ name, size }) => {
        return name.includes('foo') && size < 1000
      },
    },
  })
  ```

- Updated dependencies [[`51cb73d`](https://github.com/lynx-family/lynx-stack/commit/51cb73dd0b77d35540644cdd2e6c37db856f0e8a), [`69fb042`](https://github.com/lynx-family/lynx-stack/commit/69fb0420e297abf768c889769c95a207c480b3c7), [`a7e8b5b`](https://github.com/lynx-family/lynx-stack/commit/a7e8b5bbbab0490e7cf6f47581130e7b32739abb)]:
  - @lynx-js/runtime-wrapper-webpack-plugin@0.1.2
  - @lynx-js/template-webpack-plugin@0.8.1
  - @lynx-js/react-webpack-plugin@0.6.17
  - @lynx-js/react-alias-rsbuild-plugin@0.10.5
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/react-refresh-webpack-plugin@0.3.3
  - @lynx-js/css-extract-webpack-plugin@0.6.0

## 0.10.4

### Patch Changes

- Support `@lynx-js/react` v0.110.0. ([#770](https://github.com/lynx-family/lynx-stack/pull/770))

- Updated dependencies [[`f84a1cc`](https://github.com/lynx-family/lynx-stack/commit/f84a1cce524af653f19bfc18657851ed24a9ba79), [`0d151db`](https://github.com/lynx-family/lynx-stack/commit/0d151db39fe9c7eeb75010798948e1964a962515), [`0d151db`](https://github.com/lynx-family/lynx-stack/commit/0d151db39fe9c7eeb75010798948e1964a962515), [`51676ed`](https://github.com/lynx-family/lynx-stack/commit/51676edf4076dd2bbccaf8048c8e0abe4f3c142d), [`0d151db`](https://github.com/lynx-family/lynx-stack/commit/0d151db39fe9c7eeb75010798948e1964a962515), [`a43ae05`](https://github.com/lynx-family/lynx-stack/commit/a43ae054bbe60250b0faf7a15d23b0445bb3c594), [`0a0ef40`](https://github.com/lynx-family/lynx-stack/commit/0a0ef4094a9c81f8849605c17a4c8f08dc128171), [`9b61210`](https://github.com/lynx-family/lynx-stack/commit/9b6121090ce349156c09238cb3bb167066b35a21)]:
  - @lynx-js/react-alias-rsbuild-plugin@0.10.4
  - @lynx-js/react-webpack-plugin@0.6.16
  - @lynx-js/css-extract-webpack-plugin@0.6.0
  - @lynx-js/template-webpack-plugin@0.8.0
  - @lynx-js/react-refresh-webpack-plugin@0.3.3
  - @lynx-js/use-sync-external-store@1.5.0

## 0.10.3

### Patch Changes

- Better [zustand](https://github.com/pmndrs/zustand) support by creating an alias for `use-sync-external-store`. ([#980](https://github.com/lynx-family/lynx-stack/pull/980))

  See [lynx-family/lynx-stack#893](https://github.com/lynx-family/lynx-stack/issues/893) for more details.

- Updated dependencies [[`acc0d80`](https://github.com/lynx-family/lynx-stack/commit/acc0d80ae45cb5d9b54acec13baf88086b7ba798)]:
  - @lynx-js/runtime-wrapper-webpack-plugin@0.1.1
  - @lynx-js/react-alias-rsbuild-plugin@0.10.3
  - @lynx-js/use-sync-external-store@1.5.0
  - @lynx-js/react-refresh-webpack-plugin@0.3.3
  - @lynx-js/react-webpack-plugin@0.6.15
  - @lynx-js/css-extract-webpack-plugin@0.5.4
  - @lynx-js/template-webpack-plugin@0.7.2

## 0.10.2

### Patch Changes

- Fix lazy bundle build failed on Rspeedy v0.9.8 (with `output.iife: true`). ([#972](https://github.com/lynx-family/lynx-stack/pull/972))

- Updated dependencies [[`81361f3`](https://github.com/lynx-family/lynx-stack/commit/81361f3c72001ffdf07f2f9f53f8e43d2ff7c961), [`7097f52`](https://github.com/lynx-family/lynx-stack/commit/7097f52a53460527f786e2a8f150c3a907b8e722), [`43cd520`](https://github.com/lynx-family/lynx-stack/commit/43cd520df78c3dc77aeb347a0be8c8f3ff62cc3f)]:
  - @lynx-js/react-webpack-plugin@0.6.15
  - @lynx-js/react-alias-rsbuild-plugin@0.10.2
  - @lynx-js/template-webpack-plugin@0.7.1
  - @lynx-js/react-refresh-webpack-plugin@0.3.3
  - @lynx-js/css-extract-webpack-plugin@0.5.4

## 0.10.1

### Patch Changes

- The default value of `output.inlineScripts` should be `true` on `@lynx-js/rspeedy` <= v0.9.6. ([#923](https://github.com/lynx-family/lynx-stack/pull/923))

- Updated dependencies []:
  - @lynx-js/react-alias-rsbuild-plugin@0.10.1

## 0.10.0

### Minor Changes

- **BREAKING CHANGE**: Remove the unused `jsx` option. ([#903](https://github.com/lynx-family/lynx-stack/pull/903))

### Patch Changes

- Support `output.inlineScripts`, which controls whether to inline scripts into Lynx bundle (`.lynx.bundle`). ([#874](https://github.com/lynx-family/lynx-stack/pull/874))

  Only background thread scripts can remain non-inlined, whereas the main thread script is always inlined.

  example:

  ```js
  import { defineConfig } from '@lynx-js/rspeedy'

  export default defineConfig({
    output: {
      inlineScripts: false,
    },
  })
  ```

- Support `@lynx-js/react` v0.109.0. ([#840](https://github.com/lynx-family/lynx-stack/pull/840))

- Use `WebEncodePlugin` instead of `WebWebpackPlugin`. ([#904](https://github.com/lynx-family/lynx-stack/pull/904))

- Updated dependencies [[`7beb35e`](https://github.com/lynx-family/lynx-stack/commit/7beb35ebf72f9475c0a200c93c6b9bdaa7980e1b), [`b6e27da`](https://github.com/lynx-family/lynx-stack/commit/b6e27daf865b0627b1c3238228a4fdf65ad87ee3), [`5ddec12`](https://github.com/lynx-family/lynx-stack/commit/5ddec124ab26e61e415576d575a400e76c7bd8d2), [`77524bc`](https://github.com/lynx-family/lynx-stack/commit/77524bcf502675a182923823bf5c892846e0c729), [`fdab5dc`](https://github.com/lynx-family/lynx-stack/commit/fdab5dc9d624de0b39957695599cc8eebab90973), [`ff63b58`](https://github.com/lynx-family/lynx-stack/commit/ff63b58af137be5265458cb08db9af0aaa69c416), [`fdab5dc`](https://github.com/lynx-family/lynx-stack/commit/fdab5dc9d624de0b39957695599cc8eebab90973), [`2b83934`](https://github.com/lynx-family/lynx-stack/commit/2b83934f12c9ad9ed46ef76233d5bb12a1e6af23), [`3520031`](https://github.com/lynx-family/lynx-stack/commit/352003113596692c34d98644db401ece362bc936)]:
  - @lynx-js/template-webpack-plugin@0.7.0
  - @lynx-js/css-extract-webpack-plugin@0.5.4
  - @lynx-js/react-refresh-webpack-plugin@0.3.3
  - @lynx-js/react-webpack-plugin@0.6.14
  - @lynx-js/react-alias-rsbuild-plugin@0.10.0

## 0.9.10

### Patch Changes

- Updated dependencies [[`e599635`](https://github.com/lynx-family/lynx-stack/commit/e599635a667c2d98271e0d54b7f6d49dadbfbdba), [`c38c737`](https://github.com/lynx-family/lynx-stack/commit/c38c737096697781a154219d6b1e3b4ffbf6512f), [`d16522e`](https://github.com/lynx-family/lynx-stack/commit/d16522eee0db3cd1a6ec20fb5832fd79f89a2264)]:
  - @lynx-js/template-webpack-plugin@0.6.11
  - @lynx-js/web-webpack-plugin@0.6.7
  - @lynx-js/runtime-wrapper-webpack-plugin@0.1.0
  - @lynx-js/react-alias-rsbuild-plugin@0.9.10
  - @lynx-js/react-refresh-webpack-plugin@0.3.2
  - @lynx-js/react-webpack-plugin@0.6.13
  - @lynx-js/css-extract-webpack-plugin@0.5.3

## 0.9.9

### Patch Changes

- Fix runtime error: "SyntaxError: Identifier 'i' has already been declared". ([#651](https://github.com/lynx-family/lynx-stack/pull/651))

- Enable runtime profiling when `performance.profile` is set to true. ([#722](https://github.com/lynx-family/lynx-stack/pull/722))

- fix: resolve page crash on development mode when enabling `experimental_isLazyBundle: true` ([#653](https://github.com/lynx-family/lynx-stack/pull/653))

- Support `@lynx-js/react` v0.108.0. ([#649](https://github.com/lynx-family/lynx-stack/pull/649))

- Updated dependencies [[`ea4da1a`](https://github.com/lynx-family/lynx-stack/commit/ea4da1af0ff14e2480e49f7004a3a2616594968d), [`ca15dda`](https://github.com/lynx-family/lynx-stack/commit/ca15dda4122c5eedc1fd82cefb0cd9af7fdaa47e), [`f8d369d`](https://github.com/lynx-family/lynx-stack/commit/f8d369ded802f8d7b9b859b1f150015d65773b0f), [`ea4da1a`](https://github.com/lynx-family/lynx-stack/commit/ea4da1af0ff14e2480e49f7004a3a2616594968d)]:
  - @lynx-js/react-webpack-plugin@0.6.13
  - @lynx-js/runtime-wrapper-webpack-plugin@0.0.10
  - @lynx-js/react-alias-rsbuild-plugin@0.9.9
  - @lynx-js/react-refresh-webpack-plugin@0.3.2

## 0.9.8

### Patch Changes

- Support @lynx-js/react v0.107.0 ([#438](https://github.com/lynx-family/lynx-stack/pull/438))

- fix(web): `:root` not work on web platform ([#607](https://github.com/lynx-family/lynx-stack/pull/607))

  Note: To solve this issue, you need to upgrade your `react-rsbuild-plugin`

- Refactor: Replace built-in `background-only` implementation with npm package ([#602](https://github.com/lynx-family/lynx-stack/pull/602))

  Previously we maintained custom files:

  - `empty.ts` for background thread
  - `error.ts` for main thread validation

  Now adopting the standard `background-only` npm package

- fix(web): css selector not work for selectors with combinator and pseudo-class on WEB ([#608](https://github.com/lynx-family/lynx-stack/pull/608))

  like `.parent > :not([hidden]) ~ :not([hidden])`

  you will need to upgrade your `react-rsbuild-plugin` to fix this issue

- Updated dependencies [[`6a5fc80`](https://github.com/lynx-family/lynx-stack/commit/6a5fc80716e668bacf4ce4ff59c569683ace0ba2), [`06bb78a`](https://github.com/lynx-family/lynx-stack/commit/06bb78a6b93d4a7be7177a6269dd4337852ce90d), [`f3afaf6`](https://github.com/lynx-family/lynx-stack/commit/f3afaf6c7919d3fe60ac2dfcd8af77178436f785), [`bf9c685`](https://github.com/lynx-family/lynx-stack/commit/bf9c68501205b038043e2f315e0a690c8bc46829), [`5269cab`](https://github.com/lynx-family/lynx-stack/commit/5269cabef7609159bdd0dd14a03c5da667907424)]:
  - @lynx-js/react-webpack-plugin@0.6.12
  - @lynx-js/web-webpack-plugin@0.6.6
  - @lynx-js/template-webpack-plugin@0.6.10
  - @lynx-js/react-alias-rsbuild-plugin@0.9.8
  - @lynx-js/react-refresh-webpack-plugin@0.3.2
  - @lynx-js/css-extract-webpack-plugin@0.5.3

## 0.9.7

### Patch Changes

- Support overriding SWC configuration. ([#563](https://github.com/lynx-family/lynx-stack/pull/563))

  Now you can override configuration like `useDefineForClassFields` using `tools.swc`.

  ```js
  import { defineConfig } from '@lynx-js/rspeedy'

  export default defineConfig({
    tools: {
      swc: {
        jsc: {
          transform: {
            useDefineForClassFields: true,
          },
        },
      },
    },
  })
  ```

- Updated dependencies [[`f1ca29b`](https://github.com/lynx-family/lynx-stack/commit/f1ca29bd766377dd46583f15e1e75bca447699cd)]:
  - @lynx-js/react-webpack-plugin@0.6.11
  - @lynx-js/react-alias-rsbuild-plugin@0.9.7
  - @lynx-js/react-refresh-webpack-plugin@0.3.2
  - @lynx-js/web-webpack-plugin@0.6.5

## 0.9.6

### Patch Changes

- Updated dependencies [[`ea42e62`](https://github.com/lynx-family/lynx-stack/commit/ea42e62fbcd5c743132c3e6e7c4851770742d544), [`12e3afe`](https://github.com/lynx-family/lynx-stack/commit/12e3afe14fa46bbec817bed48b730798f777543c)]:
  - @lynx-js/web-webpack-plugin@0.6.4
  - @lynx-js/template-webpack-plugin@0.6.9
  - @lynx-js/react-alias-rsbuild-plugin@0.9.6
  - @lynx-js/react-refresh-webpack-plugin@0.3.2
  - @lynx-js/react-webpack-plugin@0.6.10
  - @lynx-js/css-extract-webpack-plugin@0.5.3

## 0.9.5

### Patch Changes

- fix: add enableCSSInvalidation for encodeCSS of css HMR, this will fix pseudo-class (such as `:active`) not working in HMR. ([#435](https://github.com/lynx-family/lynx-stack/pull/435))

- Disable `module.generator.json.JSONParse` option as it increases the bundle size of `main-thread.js`. For more detail, please see this [issue](https://github.com/webpack/webpack/issues/19319). ([#402](https://github.com/lynx-family/lynx-stack/pull/402))

- Updated dependencies [[`3e7988f`](https://github.com/lynx-family/lynx-stack/commit/3e7988f3af4b4f460eaf5add29cca19537dc1a6b), [`7243242`](https://github.com/lynx-family/lynx-stack/commit/7243242801e3a8ca0213c0ef642f69a22c39960e)]:
  - @lynx-js/css-extract-webpack-plugin@0.5.3
  - @lynx-js/template-webpack-plugin@0.6.8
  - @lynx-js/react-alias-rsbuild-plugin@0.9.5
  - @lynx-js/react-refresh-webpack-plugin@0.3.2
  - @lynx-js/react-webpack-plugin@0.6.10
  - @lynx-js/web-webpack-plugin@0.6.3

## 0.9.4

### Patch Changes

- feat: add extractStr option to pluginReactLynx ([#391](https://github.com/lynx-family/lynx-stack/pull/391))

- Convert background-only files from js to ts ([#346](https://github.com/lynx-family/lynx-stack/pull/346))

- Updated dependencies [[`f849117`](https://github.com/lynx-family/lynx-stack/commit/f84911731faa4d0f6373d1202b9b2cabb0bafc48), [`d730101`](https://github.com/lynx-family/lynx-stack/commit/d7301017a383b8825cdc813a649ef26ce1c37641), [`42217c2`](https://github.com/lynx-family/lynx-stack/commit/42217c2c77a33e729977fc7108b218a1cb868e6a), [`f03bd4a`](https://github.com/lynx-family/lynx-stack/commit/f03bd4a62f81902ba55caf10df56447c89743e62)]:
  - @lynx-js/react-webpack-plugin@0.6.10
  - @lynx-js/template-webpack-plugin@0.6.7
  - @lynx-js/react-alias-rsbuild-plugin@0.9.4
  - @lynx-js/react-refresh-webpack-plugin@0.3.2
  - @lynx-js/css-extract-webpack-plugin@0.5.2
  - @lynx-js/web-webpack-plugin@0.6.3

## 0.9.3

### Patch Changes

- Support `@lynx-js/react` v0.106.0. ([#239](https://github.com/lynx-family/lynx-stack/pull/239))

- Fix the issue where the canary version of React was not included in the `rule.include` configuration. ([#275](https://github.com/lynx-family/lynx-stack/pull/275))

- Updated dependencies [[`ba26a4d`](https://github.com/lynx-family/lynx-stack/commit/ba26a4db1ec3dcfd445dd834533b3bc10b091686), [`462e97b`](https://github.com/lynx-family/lynx-stack/commit/462e97b28c12b554c0c825c7df453bdf433749ae), [`aa1fbed`](https://github.com/lynx-family/lynx-stack/commit/aa1fbedec8459f8c830467a5b92033e3530dce80), [`d2d55ef`](https://github.com/lynx-family/lynx-stack/commit/d2d55ef9fe438c35921d9db0daa40d5228822ecc), [`6af0396`](https://github.com/lynx-family/lynx-stack/commit/6af039661844f22b65ad1b98db5c7b31df204ae4)]:
  - @lynx-js/template-webpack-plugin@0.6.6
  - @lynx-js/react-webpack-plugin@0.6.9
  - @lynx-js/runtime-wrapper-webpack-plugin@0.0.9
  - @lynx-js/web-webpack-plugin@0.6.3
  - @lynx-js/react-alias-rsbuild-plugin@0.9.3
  - @lynx-js/css-extract-webpack-plugin@0.5.2
  - @lynx-js/react-refresh-webpack-plugin@0.3.2

## 0.9.2

### Patch Changes

- Avoid entry IIFE in `main-thread.js` ([#206](https://github.com/lynx-family/lynx-stack/pull/206))

- Enable CSS minification for scoped CSS. ([#205](https://github.com/lynx-family/lynx-stack/pull/205))

- Should generate `.rspeedy/[name]/main-thread.js` instead of `.rspeedy/[name]__main-thread/main-thread.js` ([#180](https://github.com/lynx-family/lynx-stack/pull/180))

- Updated dependencies [[`984a51e`](https://github.com/lynx-family/lynx-stack/commit/984a51e62a42b7f3d2670189f722f0d51f9fce9b), [`5e01cef`](https://github.com/lynx-family/lynx-stack/commit/5e01cef366a20d48b430b11eedbf9e5141f316a2), [`315ba3b`](https://github.com/lynx-family/lynx-stack/commit/315ba3b7fac7872884edcdd5ef3e6d6230bbe115), [`315ba3b`](https://github.com/lynx-family/lynx-stack/commit/315ba3b7fac7872884edcdd5ef3e6d6230bbe115)]:
  - @lynx-js/css-extract-webpack-plugin@0.5.2
  - @lynx-js/react-webpack-plugin@0.6.8
  - @lynx-js/template-webpack-plugin@0.6.5
  - @lynx-js/react-alias-rsbuild-plugin@0.9.2
  - @lynx-js/react-refresh-webpack-plugin@0.3.2
  - @lynx-js/web-webpack-plugin@0.6.2

## 0.9.1

### Patch Changes

- Support NPM provenance. ([#30](https://github.com/lynx-family/lynx-stack/pull/30))

- fix(rspeedy/plugin-react): mkdir main:background fails in windows ([#76](https://github.com/lynx-family/lynx-stack/pull/76))

- fix(rspeedy/plugin-react): use path.posix.join for backgroundName to ensure consistent path separators across platforms. ([#122](https://github.com/lynx-family/lynx-stack/pull/122))

- Updated dependencies [[`c617453`](https://github.com/lynx-family/lynx-stack/commit/c617453aea967aba702967deb2916b5c883f03bb), [`870106f`](https://github.com/lynx-family/lynx-stack/commit/870106fcb00d54a9f952be14c9bdcc592099863c), [`ea82ef6`](https://github.com/lynx-family/lynx-stack/commit/ea82ef63e367c6bb87e4205b6014cc5e1f6896a2)]:
  - @lynx-js/runtime-wrapper-webpack-plugin@0.0.8
  - @lynx-js/react-refresh-webpack-plugin@0.3.2
  - @lynx-js/css-extract-webpack-plugin@0.5.1
  - @lynx-js/template-webpack-plugin@0.6.4
  - @lynx-js/react-webpack-plugin@0.6.7
  - @lynx-js/react-alias-rsbuild-plugin@0.9.1
  - @lynx-js/web-webpack-plugin@0.6.2

## 0.9.0

### Minor Changes

- 1abf8f0: The `targetSdkVersion` has been deprecated. Please use `engineVersion` instead, as `targetSdkVersion` is now an alias for `engineVersion`.

### Patch Changes

- 1abf8f0: feat: pass options to CssExtractPlugin
- 1abf8f0: Be compat with `@lynx-js/react` v0.105.0
- 1abf8f0: Set the default `targetSdkVersion` to 3.2.
- Updated dependencies [1abf8f0]
- Updated dependencies [1abf8f0]
- Updated dependencies [1abf8f0]
- Updated dependencies [1abf8f0]
- Updated dependencies [1abf8f0]
- Updated dependencies [1abf8f0]
  - @lynx-js/template-webpack-plugin@0.6.3
  - @lynx-js/react-webpack-plugin@0.6.6
  - @lynx-js/css-extract-webpack-plugin@0.5.0
  - @lynx-js/runtime-wrapper-webpack-plugin@0.0.7
  - @lynx-js/web-webpack-plugin@0.6.1
  - @lynx-js/react-alias-rsbuild-plugin@0.9.0
  - @lynx-js/react-refresh-webpack-plugin@0.3.1

## 0.8.1

### Patch Changes

- Updated dependencies [1472918]
  - @lynx-js/template-webpack-plugin@0.6.2
  - @lynx-js/react-alias-rsbuild-plugin@0.8.1
  - @lynx-js/react-refresh-webpack-plugin@0.3.1
  - @lynx-js/react-webpack-plugin@0.6.5
  - @lynx-js/css-extract-webpack-plugin@0.4.1
  - @lynx-js/web-webpack-plugin@0.6.1

## 0.8.0

### Minor Changes

- 19cc25b: feat: support [platform] for output.filename, the value is either `environment.lynx` or `environment.web`, the default value of output.filename now is `[name].[platform].bundle`.

### Patch Changes

- 94419fb: Support `@lynx-js/react` v0.104.0
- ad49fb1: Support CSS HMR for ReactLynx
- Updated dependencies [94419fb]
- Updated dependencies [ad49fb1]
- Updated dependencies [1bf9271]
- Updated dependencies [1407bac]
- Updated dependencies [fb4e383]
  - @lynx-js/react-webpack-plugin@0.6.5
  - @lynx-js/css-extract-webpack-plugin@0.4.1
  - @lynx-js/template-webpack-plugin@0.6.1
  - @lynx-js/web-webpack-plugin@0.6.1
  - @lynx-js/react-alias-rsbuild-plugin@0.8.0
  - @lynx-js/react-refresh-webpack-plugin@0.3.1

## 0.7.0

### Minor Changes

- e2e23e2: **BREAKING CHANGE**: Change the default `output.filename` to `[name].lynx.bundle`.
- a589e2e: **BREAKING CHANGE**: Enable CSS minification by default.

  You may turn it off using `output.minify.css: false`:

  ```js
  import { defineConfig } from '@lynx-js/rspeedy'

  export default defineConfig({
    output: {
      minify: {
        css: false,
      },
    },
  })
  ```

  Or you may use [@rsbuild/plugin-css-minimizer](https://github.com/rspack-contrib/rsbuild-plugin-css-minimizer) to use `cssnano` as CSS minimizer.

  ```js
  import { defineConfig } from '@lynx-js/rspeedy'
  import { pluginCssMinimizer } from '@rsbuild/plugin-css-minimizer'

  export default defineConfig({
    plugins: [pluginCssMinimizer()],
  })
  ```

### Patch Changes

- b3dc20c: Avoid splitting main-thread chunks.
- Updated dependencies [0d3b44c]
- Updated dependencies [0d3b44c]
- Updated dependencies [a217b02]
- Updated dependencies [227823b]
- Updated dependencies [a217b02]
- Updated dependencies [0d3b44c]
- Updated dependencies [74e0ea3]
  - @lynx-js/web-webpack-plugin@0.6.0
  - @lynx-js/css-extract-webpack-plugin@0.4.0
  - @lynx-js/react-webpack-plugin@0.6.4
  - @lynx-js/template-webpack-plugin@0.6.0
  - @lynx-js/react-alias-rsbuild-plugin@0.7.0
  - @lynx-js/react-refresh-webpack-plugin@0.3.1

## 0.6.5

### Patch Changes

- 3ca4c67: Add `enableICU` to the options of pluginReactLynx, and change the default value to `false`.
- Updated dependencies [d156485]
- Updated dependencies [3ca4c67]
- Updated dependencies [d156485]
- Updated dependencies [e406d69]
  - @lynx-js/template-webpack-plugin@0.5.7
  - @lynx-js/web-webpack-plugin@0.5.0
  - @lynx-js/css-extract-webpack-plugin@0.3.0
  - @lynx-js/react-webpack-plugin@0.6.3
  - @lynx-js/react-alias-rsbuild-plugin@0.6.5
  - @lynx-js/react-refresh-webpack-plugin@0.3.1

## 0.6.4

### Patch Changes

- 74f2ad2: Fix missing source content in `background.js.map`.
- Updated dependencies [26258c7]
- Updated dependencies [65ecd41]
  - @lynx-js/runtime-wrapper-webpack-plugin@0.0.6
  - @lynx-js/react-webpack-plugin@0.6.3
  - @lynx-js/react-alias-rsbuild-plugin@0.6.4
  - @lynx-js/react-refresh-webpack-plugin@0.3.1

## 0.6.3

### Patch Changes

- 7b84edf: feat(web): introduce new output chunk format
- 39efd7c: Change `enableRemoveCSSScope` defaults from `undefined` to `true`, now `enableRemoveCSSScope` can be:

  - `true` (by default): All CSS files are treated as global CSS.
  - `false`: All CSS files are treated as scoped CSS, and only take effect in the component that explicitly imports it.
  - `undefined`: Only use scoped CSS for CSS Modules, and treat other CSS files as global CSS. Scoped CSS is faster than global CSS, thus you can use CSS Modules to speedy up your CSS if there are performance issues.

- f1d6095: Add `pipelineSchedulerConfig` option.
- Updated dependencies [39efd7c]
- Updated dependencies [a2f8bad]
- Updated dependencies [3bf5830]
- Updated dependencies [7b84edf]
- Updated dependencies [f1d6095]
  - @lynx-js/template-webpack-plugin@0.5.6
  - @lynx-js/react-webpack-plugin@0.6.2
  - @lynx-js/web-webpack-plugin@0.4.0
  - @lynx-js/react-alias-rsbuild-plugin@0.6.3
  - @lynx-js/react-refresh-webpack-plugin@0.3.1
  - @lynx-js/css-extract-webpack-plugin@0.3.0
  - @lynx-js/runtime-wrapper-webpack-plugin@0.0.5

## 0.6.2

### Patch Changes

- e8039f2: Add `defineDCE` in plugin options. Often used to define custom macros.

  ```js
  import { pluginReactLynx } from '@lynx-js/react-rsbuild-plugin'
  import { defineConfig } from '@lynx-js/rspeedy'

  export default defineConfig({
    plugins: [
      pluginReactLynx({
        defineDCE: {
          __SOME_FALSE_DEFINE__: 'false',
        },
      }),
    ],
  })
  ```

  Different from `define` provided by bundlers like webpack, `defineDCE` works at transform time and a extra DCE (Dead Code Elimination) pass will be performed.

  For example, `import` initialized by dead code will be removed:

  ```js
  import { foo } from 'bar'

  if (__SOME_FALSE_DEFINE__) {
    foo()
    console.log('dead code')
  } else {
    console.log('reachable code')
  }
  ```

  will be transformed to:

  ```js
  console.log('reachable code')
  ```

- Updated dependencies [8dd6cca]
- Updated dependencies [e8039f2]
  - @lynx-js/template-webpack-plugin@0.5.5
  - @lynx-js/react-webpack-plugin@0.6.1
  - @lynx-js/css-extract-webpack-plugin@0.3.0
  - @lynx-js/web-webpack-plugin@0.3.1
  - @lynx-js/react-alias-rsbuild-plugin@0.6.2
  - @lynx-js/react-refresh-webpack-plugin@0.3.1

## 0.6.1

### Patch Changes

- 958efda: feat(web): bundle background.js into main-thread.js for web

  To enable this feature:

  1. set the performance.chunkSplit.strategy to `all-in-one`
  2. use the `mode:'production'` to build

  The output will be only one file.

- 958efda: fix(web): do not set publicPath to auto for all-in-one chunk
- Updated dependencies [958efda]
- Updated dependencies [89248b7]
- Updated dependencies [bf9ec8c]
  - @lynx-js/web-webpack-plugin@0.3.1
  - @lynx-js/template-webpack-plugin@0.5.4
  - @lynx-js/react-alias-rsbuild-plugin@0.6.1
  - @lynx-js/react-refresh-webpack-plugin@0.3.1
  - @lynx-js/react-webpack-plugin@0.6.0
  - @lynx-js/css-extract-webpack-plugin@0.3.0

## 0.6.0

### Minor Changes

- a30c83d: Add `compat.removeComponentAttrRegex`.

  ```js
  import { pluginReactLynx } from '@lynx-js/react-rsbuild-plugin'
  import { defineConfig } from '@lynx-js/rspeedy'

  export default defineConfig({
    plugins: [
      pluginReactLynx({
        compat: {
          removeComponentAttrRegex: 'YOUR REGEX',
        },
      }),
    ],
  })
  ```

  NOTE: This feature is deprecated and will be removed in the future. Use CodeMod instead.

- 5f8d492: **BREAKING CHANGE**: Require `@lynx-js/react` v0.103.0.
- 5f8d492: Deprecate `compat.simplifyCtorLikeReactLynx2`

### Patch Changes

- 36f8e4c: Add `enableAccessibilityElement`.
- b37e3d9: Enforced build-time errors for importing `background-only` modules in the `main-thread`.

  - use `import 'background-only'` to mark a module as restricted to the background environment. Any attempt to import such a module in the main thread will result in a build-time error.

    For example:

    ```javascript
    // bar.ts
    import 'background-only'

    export const bar = () => {
      return 'bar'
    }
    ```

    If `bar` is called in `main-thread`, build time error will be triggered.

    > 'background-only' cannot be imported from a main-thread module.

    ```tsx
    // App.tsx
    import { bar } from './bar.js'

    function App() {
      bar()
      return (
        <view>
          <text>Hello, Lynx x rspeedy</text>
        </view>
      )
    }
    ```

  - Additionally, rspeedy now supports `stats.modulesSpace`, which provides detailed dependency tracing to pinpoint the exact file or dependency causing the error.
    ```
    @ ./src/bar.ts
    @ ./src/App.tsx
    @ ./src/index.tsx
    ```

- Updated dependencies [36f8e4c]
- Updated dependencies [a30c83d]
- Updated dependencies [5f8d492]
- Updated dependencies [84cbdfe]
- Updated dependencies [a30c83d]
- Updated dependencies [5f8d492]
- Updated dependencies [5f8d492]
  - @lynx-js/template-webpack-plugin@0.5.3
  - @lynx-js/react-webpack-plugin@0.6.0
  - @lynx-js/react-refresh-webpack-plugin@0.3.1
  - @lynx-js/css-extract-webpack-plugin@0.3.0
  - @lynx-js/web-webpack-plugin@0.3.0
  - @lynx-js/react-alias-rsbuild-plugin@0.6.0

## 0.5.2

### Patch Changes

- e3be842: Support `@lynx-js/react` v0.102.0
- 21dba89: Add `options.shake` to allow custom package names to be shaken.
- Updated dependencies [e3be842]
- Updated dependencies [92fc11e]
- Updated dependencies [21dba89]
- Updated dependencies [a3c39d6]
- Updated dependencies [828e688]
  - @lynx-js/react-webpack-plugin@0.5.2
  - @lynx-js/web-webpack-plugin@0.3.0
  - @lynx-js/react-alias-rsbuild-plugin@0.5.2
  - @lynx-js/react-refresh-webpack-plugin@0.3.0

## 0.5.1

### Patch Changes

- 6730c58: Support `@lynx-js/react` v0.101.0
- Updated dependencies [6730c58]
- Updated dependencies [6730c58]
- Updated dependencies [00ab1ef]
- Updated dependencies [649b978]
- Updated dependencies [63f40cc]
- Updated dependencies [2077e5e]
- Updated dependencies [f5913e5]
  - @lynx-js/react-webpack-plugin@0.5.1
  - @lynx-js/web-webpack-plugin@0.2.1
  - @lynx-js/runtime-wrapper-webpack-plugin@0.0.4
  - @lynx-js/react-alias-rsbuild-plugin@0.5.1
  - @lynx-js/react-refresh-webpack-plugin@0.3.0
  - @lynx-js/template-webpack-plugin@0.5.2
  - @lynx-js/css-extract-webpack-plugin@0.3.0

## 0.5.0

### Minor Changes

- 91c267b: feat: enable auto `publicPath` for environment.web

  In many case, users cannot set a correct `output.assertPrefix` configuration. Typically those chunks will be uploaded after chunk dumped. Developers may be not able to know the url before those chunks are uploaded.

  In this commit, we allow webpack to infer the correct public path by the import.meta.url.

- 587a782: **BRAKING CHANGE**: Require `@lynx-js/react` v0.100.0

### Patch Changes

- 267c935: feat: upgrade web-webpack-plugin
- 4ef9d17: Move alias to a standalone plugin.
- 1938bb1: Make peerDependencies of `@lynx-js/react` optional.
- Updated dependencies [be5d731]
- Updated dependencies [47cb40c]
- Updated dependencies [ec189ad]
- Updated dependencies [3fae00a]
- Updated dependencies [667593b]
- Updated dependencies [1938bb1]
- Updated dependencies [15a9a34]
- Updated dependencies [587a782]
- Updated dependencies [4ef9d17]
- Updated dependencies [1938bb1]
- Updated dependencies [f022c94]
- Updated dependencies [587a782]
- Updated dependencies [267c935]
- Updated dependencies [5099d89]
  - @lynx-js/runtime-wrapper-webpack-plugin@0.0.3
  - @lynx-js/web-webpack-plugin@0.2.0
  - @lynx-js/css-extract-webpack-plugin@0.3.0
  - @lynx-js/react-webpack-plugin@0.5.0
  - @lynx-js/react-alias-rsbuild-plugin@0.5.0
  - @lynx-js/react-refresh-webpack-plugin@0.3.0
