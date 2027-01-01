# @lynx-js/template-webpack-plugin

## 0.17.2

### Patch Changes

- Updated dependencies [[`adf63a3`](https://github.com/lynx-family/lynx-stack/commit/adf63a379570c60a8b81dcb0bfa3db479688701d), [`f59f498`](https://github.com/lynx-family/lynx-stack/commit/f59f4984fa14b4dda9d12989692c9501d126c4dd), [`3a72006`](https://github.com/lynx-family/lynx-stack/commit/3a72006993456bdf12295009149a44d5a1e89e1f), [`2cda1dd`](https://github.com/lynx-family/lynx-stack/commit/2cda1dd966f5788f0f77627a08f6c0e0b42be352), [`233f6fa`](https://github.com/lynx-family/lynx-stack/commit/233f6faeea4a9c393a51a6034d6249e9494eede9), [`9109785`](https://github.com/lynx-family/lynx-stack/commit/9109785e902000d1a0b376f56047522d8b1ed4ad), [`32f789a`](https://github.com/lynx-family/lynx-stack/commit/32f789a5402b777f22c3df1df6f7329bef4618c9), [`ae14c18`](https://github.com/lynx-family/lynx-stack/commit/ae14c1897274f239a0ea5b5ee5c4832c5e284116)]:
  - @lynx-js/web-core@0.33.0

## 0.17.1

### Patch Changes

- Content-hash the `background` custom section of `FetchBundle` lazy bundles (`background.<8-char-sha256>`) and resolve it directly via `lynx.getCustomSectionSync('__sectionMap', bundleName)` in `loadBackgroundBundle`, preventing stale `LynxGroup`-scoped `loadScript` / bytecode cache hits after in-place lazy bundle updates at the same URL. ([#4638](https://github.com/lynx-family/lynx-stack/pull/4638))
- Updated dependencies [[`626ef4f`](https://github.com/lynx-family/lynx-stack/commit/626ef4ff6bcd92f89a0c493b940961b77a9de2ca), [`4774366`](https://github.com/lynx-family/lynx-stack/commit/4774366f06509d42bcfd5e44c4a0ef17419c52e5), [`921a826`](https://github.com/lynx-family/lynx-stack/commit/921a8261a93a7d7eced6baaaf9cb51216cce251f)]:
  - @lynx-js/web-core@0.32.0

## 0.17.0

### Minor Changes

- **Breaking change** Remove the public `LynxEncodePlugin.encodePool` getter and the JavaScript worker pool. The plugin now calls TASM `encodeAsync` directly. Native encodes run in parallel and TASM falls back to WASM on unsupported platforms. WASM encoding now runs on the calling thread. ([#4610](https://github.com/lynx-family/lynx-stack/pull/4610))

### Patch Changes

- Emit a no-op `main-thread` custom section for background-only `FetchBundle` lazy bundles so `lynx.loadScript('main-thread', ...)` does not trigger native `RenderFatal` (`111101`) when DevTool is enabled without LogBox. ([#4588](https://github.com/lynx-family/lynx-stack/pull/4588))

- Fix a lazy bundle that several entries import with an unnamed `import()`. ([#4510](https://github.com/lynx-family/lynx-stack/pull/4510))

  Each importing module gets its own chunk, and these chunks differ when the entries do not contain the same modules. A lazy bundle holds one chunk per layer, so the build failed with `Multiple assets produce different content for the same output file ".lynx/lazy-bundle/<name>/<layer>.js"`, or, when the chunk filename has a content hash, passed and one of the entries failed to load the lazy bundle.

  Such a lazy bundle is now emitted once per set of chunks, as `lazy-bundle/<name>-<hash>.[fullhash].bundle`, and every entry loads its own. Give the imports the same `webpackChunkName` to share one lazy bundle between the entries.
- Update `@lynx-js/tasm` to 0.0.58 to prevent a macOS startup crash when the native template encoder and Node-Lynx load in the same process. ([#4628](https://github.com/lynx-family/lynx-stack/pull/4628))
- Updated dependencies [[`5ededa9`](https://github.com/lynx-family/lynx-stack/commit/5ededa937032648e220d1ff41b380205aa71c667), [`63e6e56`](https://github.com/lynx-family/lynx-stack/commit/63e6e56cdd0fc34ce5cef9327939fd9a1f4f1197), [`31dca31`](https://github.com/lynx-family/lynx-stack/commit/31dca31c8ca0d02bd07f0e970ddf177880e02265), [`b9aa6ca`](https://github.com/lynx-family/lynx-stack/commit/b9aa6ca026640647b8955bfc711e7d9306b066ef), [`7d364a0`](https://github.com/lynx-family/lynx-stack/commit/7d364a0de22f342868bfce258c9779e91c5ae519), [`1563c98`](https://github.com/lynx-family/lynx-stack/commit/1563c98d41851006849e2eb443f2a21cd7318794), [`8337e00`](https://github.com/lynx-family/lynx-stack/commit/8337e000559a7a15de793f8b6f6d7ba2a2059b07)]:
  - @lynx-js/web-core@0.31.0
  - @lynx-js/css-serializer@0.1.10
  - @lynx-js/webpack-runtime-globals@0.0.10

## 0.16.13

### Patch Changes

- Fix styles from the second and subsequent CSS sections of an external bundle not matching their elements on web. The sections now share the global CSS scope in declaration order. ([#4536](https://github.com/lynx-family/lynx-stack/pull/4536))
- Updated dependencies [[`002d66c`](https://github.com/lynx-family/lynx-stack/commit/002d66cd0c33248872db6b1215f3c473aebd4b30), [`0238741`](https://github.com/lynx-family/lynx-stack/commit/0238741f7ce5ab8761cb26ff3898d9579ffa41b8)]:
  - @lynx-js/web-core@0.30.0

## 0.16.12

### Patch Changes

- Updated dependencies [[`46462ac`](https://github.com/lynx-family/lynx-stack/commit/46462ac37d95b8c1ee135a5dca56822b06560982), [`b1c8e2b`](https://github.com/lynx-family/lynx-stack/commit/b1c8e2bc1445657a0883576f486748979e28af40), [`1f66d91`](https://github.com/lynx-family/lynx-stack/commit/1f66d914620db1f5bec820b365ab5c4f6211617d), [`53b78a1`](https://github.com/lynx-family/lynx-stack/commit/53b78a1a2120907277b878ba1e0c6de473f58328), [`1f66d91`](https://github.com/lynx-family/lynx-stack/commit/1f66d914620db1f5bec820b365ab5c4f6211617d), [`a7cbe79`](https://github.com/lynx-family/lynx-stack/commit/a7cbe79bd29c50adb7aabc56a9a03309ff9b20e5), [`79c9cf3`](https://github.com/lynx-family/lynx-stack/commit/79c9cf36b65e4d4b9462d7b392d10245b8e14827), [`fa6e243`](https://github.com/lynx-family/lynx-stack/commit/fa6e24387bbba4fdc976c204e5410dfa89167d31), [`8f1e112`](https://github.com/lynx-family/lynx-stack/commit/8f1e112d22a2211c95337d5e3f1fd22d34dc16ca)]:
  - @lynx-js/web-core@0.29.0

## 0.16.11

### Patch Changes

- Updated dependencies [[`c935cd5`](https://github.com/lynx-family/lynx-stack/commit/c935cd579f35b811d9e64e5f1578024673f4688e), [`9083fe4`](https://github.com/lynx-family/lynx-stack/commit/9083fe4a85701ab549b690449a03a35099d42e31), [`681e6b7`](https://github.com/lynx-family/lynx-stack/commit/681e6b76bb99badafe1513a651d1f0c2fe46e9e8), [`681e6b7`](https://github.com/lynx-family/lynx-stack/commit/681e6b76bb99badafe1513a651d1f0c2fe46e9e8), [`681e6b7`](https://github.com/lynx-family/lynx-stack/commit/681e6b76bb99badafe1513a651d1f0c2fe46e9e8)]:
  - @lynx-js/web-core@0.28.0

## 0.16.10

### Patch Changes

- Create the TASM encode worker pool (`LynxEncodePlugin.encodePool`) on first use instead of when the package is imported. A build with no native Lynx bundle, such as one with only a `web` environment, no longer starts encode worker threads. The package can also be imported where `tinypool` and `worker_threads` are not available, such as in the browser through `@rspack/browser`. ([#4426](https://github.com/lynx-family/lynx-stack/pull/4426))
- Updated dependencies [[`04df63c`](https://github.com/lynx-family/lynx-stack/commit/04df63cde670db0399e8628fa58438855b36d628), [`8fd5903`](https://github.com/lynx-family/lynx-stack/commit/8fd59031e55378d388bc6220bb87a85e0f7d40b9), [`63bcbfc`](https://github.com/lynx-family/lynx-stack/commit/63bcbfccfa408fa651967f119cbf83152a2d08a2), [`d2100d9`](https://github.com/lynx-family/lynx-stack/commit/d2100d914e73f9562103a0979cf2846462045dc3)]:
  - @lynx-js/web-core@0.27.0

## 0.16.9

### Patch Changes

- Updated dependency `@rsbuild/core` to `2.3.3`. ([#4041](https://github.com/lynx-family/lynx-stack/pull/4041))
  Updated dependency `@rspack/lite-tapable` to `1.3.0`.
- Updated dependencies [[`a7bd55e`](https://github.com/lynx-family/lynx-stack/commit/a7bd55eb0265bb8e9ec72e0e904ae73d5b6804f7), [`731dd5c`](https://github.com/lynx-family/lynx-stack/commit/731dd5ccb989b38f5ded9cd7796e64c8117c88f8)]:
  - @lynx-js/web-core@0.26.9

## 0.16.8

### Patch Changes

- Updated dependencies [[`5de33e9`](https://github.com/lynx-family/lynx-stack/commit/5de33e96b457d9e111766c9475feb5088fbae187), [`7f055ac`](https://github.com/lynx-family/lynx-stack/commit/7f055aceff542255fa217b3e42880faf2b0ca5be), [`eba90ce`](https://github.com/lynx-family/lynx-stack/commit/eba90ce861b94e277de96bc9274dba7ebb935d1a)]:
  - @lynx-js/web-core@0.26.8

## 0.16.7

### Patch Changes

- Support lazy bundles when `splitChunks` creates common async chunks. ([#4079](https://github.com/lynx-family/lynx-stack/pull/4079))
- Updated dependencies [[`62e0a54`](https://github.com/lynx-family/lynx-stack/commit/62e0a5456040e942967a10dbc6d10d7d1f712b66)]:
  - @lynx-js/web-core@0.26.7

## 0.16.6

### Patch Changes

- Updated dependencies [[`208ef02`](https://github.com/lynx-family/lynx-stack/commit/208ef02c932bbd5a804c4ff8753739b6ec68401c), [`7336d1e`](https://github.com/lynx-family/lynx-stack/commit/7336d1e5459ef3e46feafd597848e40a02d9a98d), [`2e066a5`](https://github.com/lynx-family/lynx-stack/commit/2e066a574982aaf5d16f59de7bca07892fdde524)]:
  - @lynx-js/web-core@0.26.6
  - @lynx-js/webpack-runtime-globals@0.0.9

## 0.16.5

### Patch Changes

- Support `@lynx-js/react@0.129.0`, `@lynx-js/react-webpack-plugin@0.14.0`, and `@lynx-js/react-rsbuild-plugin@0.22.0`. ([#4026](https://github.com/lynx-family/lynx-stack/pull/4026))
- Updated dependencies [[`4f74827`](https://github.com/lynx-family/lynx-stack/commit/4f748279ddf56706fc29cf64056324c9344d8829)]:
  - @lynx-js/web-core@0.26.5

## 0.16.4

### Patch Changes

- Keep the `CSS` custom sections of an external bundle as custom sections on web. They still ride the `StyleInfo` section, and are now also written under their names into the `CustomSectionsStyleInfo` section. ([#4142](https://github.com/lynx-family/lynx-stack/pull/4142))
- Updated dependencies [[`75c770f`](https://github.com/lynx-family/lynx-stack/commit/75c770fe259896601fedb187f96ef75ac39a7839)]:
  - @lynx-js/web-core@0.26.4

## 0.16.3

### Patch Changes

- Updated dependencies []:
  - @lynx-js/web-core@0.26.3

## 0.16.2

### Patch Changes

- Correct the emitted page config key for enabling zero-percent flex basis behavior. ([#4015](https://github.com/lynx-family/lynx-stack/pull/4015))

- Keep both layers of a lazy bundle that a `webpackChunkName` names. The name is the identity of a chunk group, so writing one collapsed the main-thread and the background compilation into a single chunk: the bundle shipped with an empty `lepusCode`, and its intermediate outputs landed outside of `.lynx/lazy-bundle/<name>/`. The transform now appends `-react__<layer>` to a user-written name and the plugin strips it again, the way it did for the names the transform used to inject, so a named lazy bundle is built exactly like an unnamed one. ([#4002](https://github.com/lynx-family/lynx-stack/pull/4002))

- Updated dependency `tinypool` to `^2.2.0`. ([#3835](https://github.com/lynx-family/lynx-stack/pull/3835))
- Updated dependencies []:
  - @lynx-js/web-core@0.26.2

## 0.16.1

### Patch Changes

- Fix the JavaScript chunk of a lazy bundle ignoring `output.filenameHash`. It is now named like the entry of its layer, so `background.[contenthash:8].js` is emitted next to `main-thread.js` in production, and the chunk of a non-Lynx environment stays in that environment's output root instead of `.lynx/`. ([#3883](https://github.com/lynx-family/lynx-stack/pull/3883))
- Updated dependencies [[`c5d8272`](https://github.com/lynx-family/lynx-stack/commit/c5d8272e621a2622d783d98836c05c509252e55c), [`8d0b358`](https://github.com/lynx-family/lynx-stack/commit/8d0b358bf35ba6f2958c61da5b81dffa5c422c2d)]:
  - @lynx-js/web-core@0.26.1

## 0.16.0

### Minor Changes

- Add `customSectionNaming`, `appType` and `enableSectionBytecode`, so a caller can have a bundle assembled entirely from custom sections under names of its own. A `FetchBundle` lazy bundle is one such caller; an external bundle is another. ([#3692](https://github.com/lynx-family/lynx-stack/pull/3692))

- **BREAKING CHANGE**: Emit the intermediate files into `.lynx` instead of `.rspeedy`, since the directory is written by the Lynx build engine rather than by Rspeedy. The directory is no longer configurable: `output.distPath.intermediate` was documented as never read, and nothing else reads it now either. ([#3682](https://github.com/lynx-family/lynx-stack/pull/3682))

### Patch Changes

- Record a custom section's real location on the asset it was assembled from. An asset that moved into `customSections` kept the `lepusCode` or `manifest` location it was stamped with before the split, so consumers reading `lynx:tasm-section` were pointed at a section the bundle does not carry. ([#3776](https://github.com/lynx-family/lynx-stack/pull/3776))

- Accept `DEBUG=lynx` (and `lynx:*`, `lynx:template`) for the Lynx debug output and intermediates. It is the recommended form now that the plugins also run under Rslib and Rsbuild; `DEBUG=rspeedy` keeps working. ([#3735](https://github.com/lynx-family/lynx-stack/pull/3735))

- Assemble every main-thread entry of an external bundle into its own section instead of dropping all but the first, and leave no packed chunk of a web external bundle on disk. ([#3752](https://github.com/lynx-family/lynx-stack/pull/3752))

- Map an async chunk shared by an unnamed `import()` and a `webpackChunkName` import to the lazy bundle derived from its modules, regardless of build order. ([#3751](https://github.com/lynx-family/lynx-stack/pull/3751))

- `pluginReactLynx` registers the encoders and the background runtime wrapper for every caller, and `WebEncodePlugin` routes the custom sections of a bundle without a root into the slots the web runtime reads. `@lynx-js/lynx-bundle-rslib-config` only sets the template plugin and the main-thread wrapper up now. ([#3744](https://github.com/lynx-family/lynx-stack/pull/3744))

- Stop emitting a lazy bundle for a dynamic import whose module is also imported statically. Rspack puts such a module in the initial chunk and drops the now-empty async chunk, but keeps the chunk group, so the template was still emitted with an empty payload that nothing loads -- and the web target crashed encoding it. ([#3633](https://github.com/lynx-family/lynx-stack/pull/3633))
- Updated dependencies [[`5dfe399`](https://github.com/lynx-family/lynx-stack/commit/5dfe3999492aa4184fd8f4de9c686438f894a6f7), [`76126fc`](https://github.com/lynx-family/lynx-stack/commit/76126fcad0f16e649c372d22c013e90ad88640df), [`5f35429`](https://github.com/lynx-family/lynx-stack/commit/5f354299d85c3dbdf9d51358eecb6a2a3e5da1d1), [`f9fe5ae`](https://github.com/lynx-family/lynx-stack/commit/f9fe5aed8ec13c307ee22030cc2a925104fc7297), [`0047e35`](https://github.com/lynx-family/lynx-stack/commit/0047e3578e639a522bae8c78f596ebacfe0114ec), [`b2a8367`](https://github.com/lynx-family/lynx-stack/commit/b2a8367e4ec481f7cf026f902fb049fc1caf04ed), [`8ec51e4`](https://github.com/lynx-family/lynx-stack/commit/8ec51e4cfc778c946884cee415eb3ec2d12829a1), [`4d81264`](https://github.com/lynx-family/lynx-stack/commit/4d812643c39bd5cc48bd6e9fdbacc6d06a051a4a), [`1c50924`](https://github.com/lynx-family/lynx-stack/commit/1c509240dd5f2d5a3dbda47416ffffe711b0e877), [`b4dc3e1`](https://github.com/lynx-family/lynx-stack/commit/b4dc3e1138ee9c40e6eb46714af15d85c856e80e)]:
  - @lynx-js/web-core@0.26.0
  - @lynx-js/webpack-runtime-globals@0.0.8

## 0.15.2

### Patch Changes

- Updated dependencies [[`9c2be3e`](https://github.com/lynx-family/lynx-stack/commit/9c2be3e239daf55f55a1991a9490705aa3587f46), [`cf98e14`](https://github.com/lynx-family/lynx-stack/commit/cf98e1461a8d571350d0c125ac095cc8531ac8f8), [`3bf135c`](https://github.com/lynx-family/lynx-stack/commit/3bf135c0bc8e30a9743b4a0d0dba18337d68b881), [`ae25e93`](https://github.com/lynx-family/lynx-stack/commit/ae25e93c63cb793cf53d99ce7345de0320b68046), [`9c2be3e`](https://github.com/lynx-family/lynx-stack/commit/9c2be3e239daf55f55a1991a9490705aa3587f46)]:
  - @lynx-js/css-serializer@0.1.9
  - @lynx-js/web-core@0.25.0

## 0.15.1

### Patch Changes

- Updated dependency `@rspack/lite-tapable` to `1.1.5`. ([#3375](https://github.com/lynx-family/lynx-stack/pull/3375))
- Updated dependencies [[`948eece`](https://github.com/lynx-family/lynx-stack/commit/948eece02aa9f7051f879a21f6c51d96a99fe1aa), [`e35739a`](https://github.com/lynx-family/lynx-stack/commit/e35739aa0ca3b46b74ad0bd681c3fbfcf183c7ec), [`365cc58`](https://github.com/lynx-family/lynx-stack/commit/365cc580d076db4878ff95da7f15d2c9044fbe87)]:
  - @lynx-js/css-serializer@0.1.8
  - @lynx-js/web-core@0.24.1

## 0.15.0

### Minor Changes

- Flatten lazy bundle names into a single path segment, and shorten a name longer than 100 characters to its last directories plus a digest. ([#3362](https://github.com/lynx-family/lynx-stack/pull/3362))

### Patch Changes

- Replace every `[name]` in a custom `lazyBundleFilename`, not just the first one. ([#3361](https://github.com/lynx-family/lynx-stack/pull/3361))

- Updated dependencies [[`fd1e300`](https://github.com/lynx-family/lynx-stack/commit/fd1e300fb6f94dc4336a4fd1999c244a2e64f3a3), [`5fbabb8`](https://github.com/lynx-family/lynx-stack/commit/5fbabb8fb06fd9a46d20348ea7ec8b1a9e6e1c85), [`cc5c714`](https://github.com/lynx-family/lynx-stack/commit/cc5c71453f12a3feb3f78b6067a049ef52b4fcd5)]:
  - @lynx-js/web-core@0.24.0

## 0.14.1

### Patch Changes

- Print TASM encode timing output for `DEBUG=rspeedy:template` and `DEBUG=rspeedy:*`. ([#3285](https://github.com/lynx-family/lynx-stack/pull/3285))

- Keep the sidecar source maps of the intermediate assets that `WebEncodePlugin` inlines into the encoded `.web.bundle`. Fixes #2964. ([#3250](https://github.com/lynx-family/lynx-stack/pull/3250))

- Updated dependencies [[`080da86`](https://github.com/lynx-family/lynx-stack/commit/080da8606b9792b2eb5aa59cbcbd7807ad598ce2), [`aeb9438`](https://github.com/lynx-family/lynx-stack/commit/aeb9438f817473f0f04baf719ef04d709f3894d6), [`e42a1a6`](https://github.com/lynx-family/lynx-stack/commit/e42a1a6e089a49f2647694ccae3301a291ff1129)]:
  - @lynx-js/web-core@0.23.1

## 0.14.0

### Minor Changes

- Rename the lazy bundle output directory from `async/` to `lazy-bundle/`. ([#2993](https://github.com/lynx-family/lynx-stack/pull/2993))

  Lazy bundles can now also be loaded synchronously with `import(..., { with: { mode: 'sync' } })`, so the `async/` directory name no longer matches how they are used. The default `lazyBundleFilename` becomes `lazy-bundle/[name].[fullhash].bundle`, and the intermediate outputs move from `.rspeedy/async/<name>/` to `.rspeedy/lazy-bundle/<name>/` accordingly.

  Update deployment scripts that reference the `dist/async/` directory to use `dist/lazy-bundle/` instead.

  `@lynx-js/css-extract-webpack-plugin` requires `@lynx-js/template-webpack-plugin` `^0.14.0`.

### Patch Changes

- Update `@rspack/lite-tapable` from `1.1.0` to `1.1.2` ([#3198](https://github.com/lynx-family/lynx-stack/pull/3198))

- Update `@jridgewell/trace-mapping` from `^0.3.29` to `^0.3.31` ([#3084](https://github.com/lynx-family/lynx-stack/pull/3084))

- Update `@lynx-js/tasm` from `0.0.39` to `0.0.48` ([#3085](https://github.com/lynx-family/lynx-stack/pull/3085))

- Update `css-tree` from `^3.1.0` to `^3.2.1` ([#3118](https://github.com/lynx-family/lynx-stack/pull/3118))

- Enable new sticky, zero-percent flex basis, and grid placement shorthand config flags by default. ([#3013](https://github.com/lynx-family/lynx-stack/pull/3013))

- Updated dependencies [[`7c08120`](https://github.com/lynx-family/lynx-stack/commit/7c08120315f1802d84d2f01a0075293c7e0059cb), [`924106b`](https://github.com/lynx-family/lynx-stack/commit/924106b049a0764900f2557abc1c31aec77ad037), [`0d3623b`](https://github.com/lynx-family/lynx-stack/commit/0d3623bae7741223083b2723af87a0d32226d01e), [`f5da344`](https://github.com/lynx-family/lynx-stack/commit/f5da34447cc8884cf7ca518f6fc1c1544be61352), [`6369383`](https://github.com/lynx-family/lynx-stack/commit/63693831513364aae6c2d8d13b3f6a50303a8d42), [`e75b561`](https://github.com/lynx-family/lynx-stack/commit/e75b5619c567d9fd28897990281f6332bf6d88c4), [`40c9804`](https://github.com/lynx-family/lynx-stack/commit/40c9804713ee982b99da37981e2e34408c370c77)]:
  - @lynx-js/web-core@0.23.0
  - @lynx-js/css-serializer@0.1.7

## 0.13.0

### Minor Changes

- Deduplicate lazy bundles: the same file imported via different paths (relative or alias) now produces a single bundle. ([#2961](https://github.com/lynx-family/lynx-stack/pull/2961))

  Async chunk groups are grouped by the resolved module of their dynamic imports instead of the chunk name derived from the raw import request, so `./Foo.jsx`, `../Foo.jsx` and `@/Foo.jsx` all load the same `async/src/Foo.jsx.[fullhash].bundle`, and a request that resolves above the compiler context no longer escapes the `async/` directory.

- Stop injecting `webpackChunkName` into dynamic imports so lazy bundle intermediate files stay inside the output directory. ([#2961](https://github.com/lynx-family/lynx-stack/pull/2961))

  The ReactLynx transform injected `webpackChunkName: "<request>-react__<layer>"`, so a dynamic import resolving above the compiler context (e.g. `import('../../Foo.js')`) leaked `../` into `[name]`/`[id]` and the intermediate js/css/hmr files escaped the output directory. Async chunks now keep rspack's own ids, `__webpack_require__.lynx_aci` maps them by chunk id, and each lazy bundle's intermediate JS and CSS are emitted under `.rspeedy/async/<bundle-name>/<layer>.js` and `<layer>.css` next to its other intermediate outputs (`tasm.json`, `debug-metadata.json`, CSS hot-update files). Explicit `webpackChunkName` comments written by users are still honored and keep the user-controlled `[name]` placement. Main-thread chunks no longer emit CSS hot-update files — CSS only exists on the background thread, and the main-thread HMR runtime receives updates from it.

  These packages release together and must be upgraded together: `@lynx-js/react-webpack-plugin` and `@lynx-js/css-extract-webpack-plugin` require `@lynx-js/template-webpack-plugin` `^0.13.0`, and `@lynx-js/react-rsbuild-plugin` requires `@lynx-js/react` `^0.123.0`.

- Encode async lazy-bundle chunks with `customSections` (main-thread / background / ([#2584](https://github.com/lynx-family/lynx-stack/pull/2584))
  CSS) for the `fetchBundle` loader, and emit a per-chunk `mode` map (empty maps
  are skipped so no invalid `undefined = {}` is generated). Importing the same
  bundle with conflicting `sync`/`async` modes now fails the build with one error
  per bundle, naming the import request and the importing modules, and falls back
  to `mode: 'async'` until fixed.

### Patch Changes

- Updated dependencies [[`60cb231`](https://github.com/lynx-family/lynx-stack/commit/60cb23172e40af8dd62a5f961a9f053c482030fc), [`fec4237`](https://github.com/lynx-family/lynx-stack/commit/fec4237b2257455a40a68f33864fb713c147f7d4)]:
  - @lynx-js/web-core@0.22.2
  - @lynx-js/webpack-runtime-globals@0.0.7

## 0.12.2

### Patch Changes

- Updated dependencies []:
  - @lynx-js/web-core@0.22.1

## 0.12.1

### Patch Changes

- Updated dependencies [[`46573b5`](https://github.com/lynx-family/lynx-stack/commit/46573b5f7fb59a8f85492cb1f6929887d77a5a42), [`88922df`](https://github.com/lynx-family/lynx-stack/commit/88922df8e09696eb4e24a027e3ed7269f9cc05f1)]:
  - @lynx-js/web-core@0.22.0

## 0.12.0

### Minor Changes

- Add unified `debug-metadata.json` per Lynx entry. ([#2642](https://github.com/lynx-family/lynx-stack/pull/2642))

  - New `@lynx-js/debug-metadata` schema package (zero-dep).
  - New `@lynx-js/debug-metadata-rsbuild-plugin` emits the file and serves `?field=…` queries in dev.
  - JS `//# sourceMappingURL=` and tasm `templateDebugUrl` repointed at the new endpoint.
  - `debug-info.json` no longer written to disk.
  - Auto-registered by Rspeedy — zero user config.

- **BREAKING CHANGE** ([#2803](https://github.com/lynx-family/lynx-stack/pull/2803))

  Drop webpack support — the plugins now target Rspack only. All public types come from `@rspack/core` instead of `webpack` (e.g. `Compiler`, `Compilation`, `LoaderContext`), and the `webpack` dependency is removed.

- Enable `syncXElementRegistry` in the generated page config by default. ([#2784](https://github.com/lynx-family/lynx-stack/pull/2784))

  This lets the runtime sync the XElement registry during page setup, so the open-source `<input>` / `<textarea>` map to the new XElement implementation (`x-input-ng` / `x-textarea-ng`) instead of the deprecated legacy elements.

### Patch Changes

- Encode entry templates concurrently on the shared worker pool, speeding up multi-page builds. ([#2757](https://github.com/lynx-family/lynx-stack/pull/2757))

- Always inline a lazy bundle's background (bts) chunk. ([#2715](https://github.com/lynx-family/lynx-stack/pull/2715))

  A lazy bundle (`appType: "DynamicComponent"`) runs its background synchronously when the bundle is required, so its bts must be inlined into `app-service.js`. Previously a non-matching `inlineScripts` matcher could externalize it via `lynx.requireModuleAsync`, leaving the module unavailable at `installChunk` time and breaking the bundle. The bts of a lazy bundle is now always inlined regardless of `inlineScripts`; the option still applies to card templates.

- Prefix Lynx runtime module names with `webpack/runtime/` (e.g. `Lynx async chunks` → `webpack/runtime/lynx async chunks`), matching the path-structured naming of the bundler's built-in runtime modules. The previous bare names had no path segment, so when they appear as a source-map `sources` entry under a `file://` module-filename template they collapsed into an invalid URL authority (the space-containing name became the host) and broke `SourceMapConsumer` parsing. ([#2642](https://github.com/lynx-family/lynx-stack/pull/2642))

- Updated dependencies [[`5891d0f`](https://github.com/lynx-family/lynx-stack/commit/5891d0fdffc0002770fc5ca4476c537d182239e8), [`7b135f4`](https://github.com/lynx-family/lynx-stack/commit/7b135f403b063c9d26b922c6a6366856de241adf), [`7b4616b`](https://github.com/lynx-family/lynx-stack/commit/7b4616b97716a67f6a0f23a0298acb4e20f4a3f9)]:
  - @lynx-js/web-core@0.21.1

## 0.11.2

### Patch Changes

- Updated dependencies [[`2d51569`](https://github.com/lynx-family/lynx-stack/commit/2d51569285b3caa789d86cadf512b3fdecb66336), [`52cc7f0`](https://github.com/lynx-family/lynx-stack/commit/52cc7f0e325b2eaf0c31822e28a8d4988988e079)]:
  - @lynx-js/web-core@0.21.0

## 0.11.1

### Patch Changes

- feat(web): enable web binary template by default ([#2545](https://github.com/lynx-family/lynx-stack/pull/2545))

  The default encoding format for the web platform template has been changed from JSON to Binary.

  **Benefits for developers:**

  - **Smaller output size:** Binary templates are more compact than JSON strings, reducing the final bundle size.
  - **Faster load performance:** Binary templates parse faster than JSON in the runtime, improving the time-to-interactive for web applications.

  **How to turn off this feature:**
  If you encounter any issues with the new binary template format, you can revert to the previous JSON format by setting the environment variable `EXPERIMENTAL_USE_WEB_BINARY_TEMPLATE` to `'false'` or `'0'` before running your build commands. For example:
  `EXPERIMENTAL_USE_WEB_BINARY_TEMPLATE=false rspeedy build`

  **Upgrade to `@lynx-js/web-core@0.20.2` could support the new output format**

  See [`@lynx-js/web-core` Changelog](https://lynx-stack.dev/changelog/lynx-js--web-core)

- Run TASM template encoding in a shared `tinypool` worker pool so multi-entry builds encode in parallel and watch-mode rebuilds reuse warm workers. ([#2634](https://github.com/lynx-family/lynx-stack/pull/2634))

- Make `LynxTemplatePlugin.getLynxTemplatePluginHooks` a cross-module singleton so duplicate copies of this package (e.g. from npm hoist conflicts) share the same hooks per compilation. ([#2624](https://github.com/lynx-family/lynx-stack/pull/2624))

- Update the @lynx-js/tasm dependency to 0.0.39 and align React template attribute descriptors with it. ([#2643](https://github.com/lynx-family/lynx-stack/pull/2643))

- Updated dependencies [[`ee79eff`](https://github.com/lynx-family/lynx-stack/commit/ee79effbd6e291e1eb9d03a1b89ec5c00304a389), [`ded4de9`](https://github.com/lynx-family/lynx-stack/commit/ded4de90573f095ddae129f6d3e2c483e8da37ed), [`cf01e94`](https://github.com/lynx-family/lynx-stack/commit/cf01e940b1c03c801ea7c5ba0e4d1788c3ca15c1), [`b989c1c`](https://github.com/lynx-family/lynx-stack/commit/b989c1c0658177b054744fd92d76b5505cda2a23), [`8417e68`](https://github.com/lynx-family/lynx-stack/commit/8417e686cba5ae8a0f8e8bda96d2f1e21dff15c3)]:
  - @lynx-js/web-core@0.20.4

## 0.11.0

### Minor Changes

- Add CSS source map support and source-mapped template encode diagnostics. ([#2483](https://github.com/lynx-family/lynx-stack/pull/2483))

### Patch Changes

- fix: genStyleInfo should also preserve CSS variable fallback values when encoding web-core stylesheets so declarations like `var(--token, rgba(...))` are emitted with their fallback intact. ([#2502](https://github.com/lynx-family/lynx-stack/pull/2502))

- Updated dependencies [[`e179680`](https://github.com/lynx-family/lynx-stack/commit/e1796803444ba70efa86609b620c3a753b6694de), [`8352530`](https://github.com/lynx-family/lynx-stack/commit/83525306ec566ba412d9ac5c5d72456d642509f7), [`30f0277`](https://github.com/lynx-family/lynx-stack/commit/30f02775f9b3e73035f16019f2396fb2160b9a65), [`887b8aa`](https://github.com/lynx-family/lynx-stack/commit/887b8aa98287a38ec40fab6d3d41a71abcc4328e), [`1d4abfc`](https://github.com/lynx-family/lynx-stack/commit/1d4abfc6c5ed6f8b7d9a2f3cf7d24650bc18fd26), [`25e196b`](https://github.com/lynx-family/lynx-stack/commit/25e196b3790295b1cbf0fe77a0fdcbe55a9e9a07), [`fb7bc84`](https://github.com/lynx-family/lynx-stack/commit/fb7bc84534e6ada5aea82ef70202950855f61dff), [`9e149c4`](https://github.com/lynx-family/lynx-stack/commit/9e149c47f8cde85f37253ab41fc286ec511af862), [`30f0277`](https://github.com/lynx-family/lynx-stack/commit/30f02775f9b3e73035f16019f2396fb2160b9a65), [`9e149c4`](https://github.com/lynx-family/lynx-stack/commit/9e149c47f8cde85f37253ab41fc286ec511af862)]:
  - @lynx-js/css-serializer@0.1.6
  - @lynx-js/web-core@0.20.3

## 0.10.9

### Patch Changes

- Introduce `LynxDebugMetadataPlugin` to emit debug-metadata assets. ([#2402](https://github.com/lynx-family/lynx-stack/pull/2402))

- Updated dependencies [[`24c4c69`](https://github.com/lynx-family/lynx-stack/commit/24c4c695022de45831cbab8c2c94dc931fedc256), [`7332eb4`](https://github.com/lynx-family/lynx-stack/commit/7332eb4ff7ee736b28d32fb0ef29d1b5d1d5059d), [`fd0cc6e`](https://github.com/lynx-family/lynx-stack/commit/fd0cc6ea8bb67b19ab9fb2203ccb6835405dd8c1), [`e5b0f66`](https://github.com/lynx-family/lynx-stack/commit/e5b0f6681961a444e955ec4f8892c9db5ec3fd43), [`5aa97d8`](https://github.com/lynx-family/lynx-stack/commit/5aa97d8f6da11d8ad8f5fdb4df39a8c39ff80180), [`5c39654`](https://github.com/lynx-family/lynx-stack/commit/5c396543f1c97e626f49a0970974d996edf8d942)]:
  - @lynx-js/web-core@0.20.2

## 0.10.8

### Patch Changes

- Updated dependencies [[`156d64d`](https://github.com/lynx-family/lynx-stack/commit/156d64da67e83dfc92e63568cee602c21db873cf), [`5151fcf`](https://github.com/lynx-family/lynx-stack/commit/5151fcf32310339a1b4634c5aec921363f423e01), [`b630df2`](https://github.com/lynx-family/lynx-stack/commit/b630df27ae9a21f3d0466ec6858ef05626ee975a), [`59d11b2`](https://github.com/lynx-family/lynx-stack/commit/59d11b2549e5d2ca2ef18c5fe238c468e6db7d9a)]:
  - @lynx-js/css-serializer@0.1.5
  - @lynx-js/web-core@0.20.1

## 0.10.7

### Patch Changes

- use path.posix.format instead of path.format to ensure consistent path separators across platforms ([#2359](https://github.com/lynx-family/lynx-stack/pull/2359))

- Updated dependencies [[`75960cd`](https://github.com/lynx-family/lynx-stack/commit/75960cdcb3ed343e0f9746ba4d3f909d06c64ae2), [`518c310`](https://github.com/lynx-family/lynx-stack/commit/518c310ee38cd7b54e8e5ac5c0a0d27cc63a5189), [`863469e`](https://github.com/lynx-family/lynx-stack/commit/863469e7eae3e1a69181ff148309bf1037d1eb5e), [`dc18c5c`](https://github.com/lynx-family/lynx-stack/commit/dc18c5c191b6df8608e4707bf15bf9d89f2baf6e), [`7d242f3`](https://github.com/lynx-family/lynx-stack/commit/7d242f398930a941d3f18b1ca63dc78138a09351), [`62bebcf`](https://github.com/lynx-family/lynx-stack/commit/62bebcf66662b3473ab7e173f78d5c355f2d95ad), [`75960cd`](https://github.com/lynx-family/lynx-stack/commit/75960cdcb3ed343e0f9746ba4d3f909d06c64ae2), [`182f568`](https://github.com/lynx-family/lynx-stack/commit/182f56808444fd6c4b7a65f634f8cca537bc4d0b), [`1aa051d`](https://github.com/lynx-family/lynx-stack/commit/1aa051dec603af0008ad0c941a7ba869279acb03), [`6b46f7e`](https://github.com/lynx-family/lynx-stack/commit/6b46f7e9200ee38999c6257ee5a8a3f4261746b8), [`fcda36a`](https://github.com/lynx-family/lynx-stack/commit/fcda36a7c3cd7521a482911aff15be0e17637de1), [`182f568`](https://github.com/lynx-family/lynx-stack/commit/182f56808444fd6c4b7a65f634f8cca537bc4d0b), [`138f727`](https://github.com/lynx-family/lynx-stack/commit/138f7270e39e344ed4b1fecd8a0aef7908a3acd3), [`138f727`](https://github.com/lynx-family/lynx-stack/commit/138f7270e39e344ed4b1fecd8a0aef7908a3acd3)]:
  - @lynx-js/web-core@0.20.0

## 0.10.6

### Patch Changes

- Updated dependencies [[`d034dae`](https://github.com/lynx-family/lynx-stack/commit/d034dae124f8a96faa11028b131173703e49b23f)]:
  - @lynx-js/web-core-wasm@0.0.6

## 0.10.5

### Patch Changes

- feat: allow `templateDebugUrl` to be customized via `output.publicPath` or the `beforeEncode` hook. ([#2274](https://github.com/lynx-family/lynx-stack/pull/2274))

- feat: opt-in the web platform's new binary output format ([#2281](https://github.com/lynx-family/lynx-stack/pull/2281))

  Introduce a new flag to enable the new binary output format.

  Currently it's an internal-use-only flag that will be removed in the future; set the corresponding environment variable to 'true' to enable it.

- Updated dependencies []:
  - @lynx-js/web-core-wasm@0.0.5

## 0.10.4

### Patch Changes

- Move `cssChunksToMap` implementation from `@lynx-js/template-webpack-plugin` to `@lynx-js/css-serializer` for future reuse. ([#2269](https://github.com/lynx-family/lynx-stack/pull/2269))

- Updated dependencies [[`9033e2d`](https://github.com/lynx-family/lynx-stack/commit/9033e2d6c7c0c2405ecbbf73446239dd65b4a177)]:
  - @lynx-js/css-serializer@0.1.4

## 0.10.3

### Patch Changes

- Fix "Failed to load CSS update file" for lazy bundle ([#2150](https://github.com/lynx-family/lynx-stack/pull/2150))

- Fix "TypeError: cannot read property 'call' of undefined" error of lazy bundle HMR. ([#2146](https://github.com/lynx-family/lynx-stack/pull/2146))

## 0.10.2

### Patch Changes

- Polyfill `lynx.requireModuleAsync` to allow cache same parallel requests. ([#2108](https://github.com/lynx-family/lynx-stack/pull/2108))

## 0.10.1

### Patch Changes

- fix: pass updated css from encodeData to resolvedEncodeOptions ([#2053](https://github.com/lynx-family/lynx-stack/pull/2053))

  Previously, the initial CSS was used in resolvedEncodeOptions instead of the potentially updated CSS from encodeData after the beforeEncode hook. This fix ensures resolvedEncodeOptions receives the latest CSS data.

## 0.10.0

### Minor Changes

- Merge all css chunk and generate a `.css.hot-update.json` file for each bundle. ([#1965](https://github.com/lynx-family/lynx-stack/pull/1965))

## 0.9.2

### Patch Changes

- Set main thread JS basename to `lepusCode.filename` in tasm encode data. It will ensure a filename is reported on MTS error without devtools enabled. ([#1949](https://github.com/lynx-family/lynx-stack/pull/1949))

- Upgrade `@lynx-js/tasm` to `0.0.20`. ([#1943](https://github.com/lynx-family/lynx-stack/pull/1943))

- refactor: move web style info generation to the encode phase ([#1975](https://github.com/lynx-family/lynx-stack/pull/1975))

## 0.9.1

### Patch Changes

- Remove `compiler.hooks.initialize` as [it's not called in child compilers](https://github.com/web-infra-dev/rspack/blob/aa4ad886b900770787ecddd625d3e24a51b6b99c/packages/rspack/src/rspack.ts#L78). ([#1898](https://github.com/lynx-family/lynx-stack/pull/1898))

## 0.9.0

### Minor Changes

- **BREAKING CHANGE:** Remove the `enableParallelElement` and `pipelineSchedulerConfig` options. ([#1705](https://github.com/lynx-family/lynx-stack/pull/1705))

  Since the thread element resolution is still in experimental stage and may have stability risks, it will be disabled by default after this change.

- **BREAKING CHANGE**: Remove the `enableICU` option. ([#1800](https://github.com/lynx-family/lynx-stack/pull/1800))

## 0.8.6

### Patch Changes

- fix: add appType field for lazy bundle for web ([#1738](https://github.com/lynx-family/lynx-stack/pull/1738))

## 0.8.5

### Patch Changes

- Always inline the background script that contains rspack runtime module. ([#1582](https://github.com/lynx-family/lynx-stack/pull/1582))

- Updated dependencies [[`aaca8f9`](https://github.com/lynx-family/lynx-stack/commit/aaca8f91d177061c7b0430cc5cb21a3602897534)]:
  - @lynx-js/webpack-runtime-globals@0.0.6

## 0.8.4

### Patch Changes

- Fix invalid `module.exports=;` syntax in app-service.js. ([#1501](https://github.com/lynx-family/lynx-stack/pull/1501))

## 0.8.3

### Patch Changes

- feat: support elementTemplate for web ([#1374](https://github.com/lynx-family/lynx-stack/pull/1374))

## 0.8.2

### Patch Changes

- Fix the `Syntax Error: expecting ';'` error of chunk splitting ([#1279](https://github.com/lynx-family/lynx-stack/pull/1279))

## 0.8.1

### Patch Changes

- feat: `::placeholder` will be compiled to `part(input)::placeholder`, which means you can use pseudo-element CSS to add placeholder styles to input and textarea. ([#1158](https://github.com/lynx-family/lynx-stack/pull/1158))

  ```
  // before
  <input placeholder-color='red' placeholder-font-weight='bold' placeholder-font-size='20px'>

  // after
  <input>

  input::placeholder {
    color: red;
    font-weight: bold;
    font-size: 20px;
  }
  ```

- Enable fine-grained control for `output.inlineScripts` ([#883](https://github.com/lynx-family/lynx-stack/pull/883))

  ```ts
  type InlineChunkTestFunction = (params: {
    size: number;
    name: string;
  }) => boolean;

  type InlineChunkTest = RegExp | InlineChunkTestFunction;

  type InlineChunkConfig =
    | boolean
    | InlineChunkTest
    | { enable?: boolean | 'auto'; test: InlineChunkTest };
  ```

  ```ts
  import { defineConfig } from '@lynx-js/rspeedy';

  export default defineConfig({
    output: {
      inlineScripts: ({ name, size }) => {
        return name.includes('foo') && size < 1000;
      },
    },
  });
  ```

## 0.8.0

### Minor Changes

- Remove `EncodeCSSOptions` and `encodeCSS` to ensure consistent encoding options are used across CSS HMR updates and the main template. ([#1033](https://github.com/lynx-family/lynx-stack/pull/1033))

### Patch Changes

- Avoid generating lazy bundles when there are no chunk name. ([#1090](https://github.com/lynx-family/lynx-stack/pull/1090))

  E.g.: using `import.meta.webpackContext`.

## 0.7.2

### Patch Changes

- Updated dependencies [[`ccb4254`](https://github.com/lynx-family/lynx-stack/commit/ccb4254cf4008362e2536a473660c4e3453e5a64)]:
  - @lynx-js/css-serializer@0.1.3

## 0.7.1

### Patch Changes

- feat: Merge the absent configurations for `.web.bundle`. ([#884](https://github.com/lynx-family/lynx-stack/pull/884))

  Before this change, the configuration of pageConfig in `.web.bundle` was `compilerOptions`. After this commit, pageConfig will be a combination of `compilerOptions` and `sourceContent.config`.

## 0.7.0

### Minor Changes

- Rename `lepus` to `mainThreadAssets` in `beforeEmit` hook. ([#901](https://github.com/lynx-family/lynx-stack/pull/901))

- Remove the unused `encodeBinary` option of `LynxEncodePlugin`. ([#880](https://github.com/lynx-family/lynx-stack/pull/880))

### Patch Changes

- Support `output.inlineScripts`, which controls whether to inline scripts into Lynx bundle (`.lynx.bundle`). ([#874](https://github.com/lynx-family/lynx-stack/pull/874))

  Only background thread scripts can remain non-inlined, whereas the main thread script is always inlined.

  example:

  ```js
  import { defineConfig } from '@lynx-js/rspeedy';

  export default defineConfig({
    output: {
      inlineScripts: false,
    },
  });
  ```

- refactor: code clean ([#897](https://github.com/lynx-family/lynx-stack/pull/897))

  rename many internal apis to make logic be clear:

  multi-thread: startMainWorker -> prepareMainThreadAPIs -> startMainThread -> createMainThreadContext(new MainThreadRuntime)
  all-on-ui: prepareMainThreadAPIs -> startMainThread -> createMainThreadContext(new MainThreadRuntime)

- Add `WebEncodePlugin`. ([#904](https://github.com/lynx-family/lynx-stack/pull/904))

  This is previously known as `WebWebpackPlugin` from `@lynx-js/web-webpack-plugin`.

- Fix a bug that the `lepus` arg of `beforeEmit` hook does not contains the `root` main chunk of the main thread. ([#898](https://github.com/lynx-family/lynx-stack/pull/898))

## 0.6.11

### Patch Changes

- Be compatible with rspack-manifest-plugin. ([#812](https://github.com/lynx-family/lynx-stack/pull/812))

  Now only the `[name].lynx.bundle` and `[name].web.bundle` would exist in `manifest.json`.

  See [lynx-family/lynx-stack#763](https://github.com/lynx-family/lynx-stack/issues/763) for details.

- Avoid CSS encode crash on Web platform. ([#814](https://github.com/lynx-family/lynx-stack/pull/814))

## 0.6.10

### Patch Changes

- Fix CSS import order when `enableCSSSelector` is false. ([#609](https://github.com/lynx-family/lynx-stack/pull/609))

  When the `enableCSSSelector` option is set to false, style rule priority is inversely related to `@import` order(Lynx CSS engine has the incorrect behavior). Reversing the import order to maintain correct priority is required. For example:

  ```css
  @import "0.css";
  @import "1.css";
  ```

  will convert to:

  ```css
  @import "1.css";
  @import "0.css";
  ```

## 0.6.9

### Patch Changes

- Fix incorrect hash of `background.[contenthash].js` in `.lynx.bundle` files. ([#498](https://github.com/lynx-family/lynx-stack/pull/498))

## 0.6.8

### Patch Changes

- fix: add enableCSSInvalidation for encodeCSS of css HMR, this will fix pseudo-class (such as `:active`) not working in HMR. ([#435](https://github.com/lynx-family/lynx-stack/pull/435))

## 0.6.7

### Patch Changes

- fix: merge different chunk groups for same output filename ([#371](https://github.com/lynx-family/lynx-stack/pull/371))

## 0.6.6

### Patch Changes

- expose main.lynx.bundle to compiler ([#231](https://github.com/lynx-family/lynx-stack/pull/231))

## 0.6.5

### Patch Changes

- The code of lazy bundle should be minimized. ([#177](https://github.com/lynx-family/lynx-stack/pull/177))

## 0.6.4

### Patch Changes

- Support NPM provenance. ([#30](https://github.com/lynx-family/lynx-stack/pull/30))

- Use WASM when NAPI is not available. ([#138](https://github.com/lynx-family/lynx-stack/pull/138))

- Add `defaultOverflowVisible` option to `LynxTemplatePlugin`. ([#78](https://github.com/lynx-family/lynx-stack/pull/78))

  ```js
  import { LynxTemplatePlugin } from '@lynx-js/template-webpack-plugin';

  new LynxTemplatePlugin({
    defaultOverflowVisible: false,
  });
  ```

- Updated dependencies [[`c617453`](https://github.com/lynx-family/lynx-stack/commit/c617453aea967aba702967deb2916b5c883f03bb)]:
  - @lynx-js/webpack-runtime-globals@0.0.5
  - @lynx-js/css-serializer@0.1.2

## 0.6.3

### Patch Changes

- 1abf8f0: Set the default value of `enableNativeList` to `true`.
- 1abf8f0: Add `entryNames` parameter to `beforeEncode` hook.

  ```js
  import { LynxTemplatePlugin } from '@lynx-js/template-webpack-plugin';

  const hooks = LynxTemplatePlugin.getLynxTemplatePluginHooks(compilation);
  hooks.beforeEncode.tap('MyPlugin', ({ entryNames }) => {
    console.log(entryNames);
  });
  ```

- 1abf8f0: Set the default `targetSdkVersion` to 3.2.

## 0.6.2

### Patch Changes

- 1472918: Change the lazy bundle filename to `async/[name].[fullhash].bundle`.

## 0.6.1

### Patch Changes

- ad49fb1: Support CSS HMR for ReactLynx
- 1407bac: Avoid special chunk id (e.g. "@scope/some-pkg-react:main-thread") to corrupt main-thread.js

## 0.6.0

### Minor Changes

- a217b02: **BREAKING CHANGE**: Require `@lynx-js/css-extract-webpack-plugin` v0.4.0.
- 0d3b44c: **BREAKING CHANGE**: Move `beforeEmit` and `afterEmit` hooks from `LynxEncodePlugin` to `LynxTemplatePlugin`.

  Use `LynxTemplatePlugin.getLynxTemplatePluginHooks` instead.

  ```diff
  - const hooks = LynxEncodePlugin.getLynxEncodePluginHooks()
  + const hooks = LynxTemplatePlugin.getLynxTemplatePluginHooks()
  ```

### Patch Changes

- 227823b: Use `async/[name]/template.[fullhash].js` for lazy template.

## 0.5.7

### Patch Changes

- d156485: feat: add the type of `sourceContent` field
- 3ca4c67: Add `enableICU` to the options of pluginReactLynx, and change the default value to `false`.
- Updated dependencies [1f791a3]
  - @lynx-js/css-serializer@0.1.1

## 0.5.6

### Patch Changes

- 39efd7c: Change `enableRemoveCSSScope` defaults from `undefined` to `true`, now `enableRemoveCSSScope` can be:

  - `true` (by default): All CSS files are treated as global CSS.
  - `false`: All CSS files are treated as scoped CSS, and only take effect in the component that explicitly imports it.
  - `undefined`: Only use scoped CSS for CSS Modules, and treat other CSS files as global CSS. Scoped CSS is faster than global CSS, thus you can use CSS Modules to speedy up your CSS if there are performance issues.

- a2f8bad: Avoid extra `loadScript` calls.
- f1d6095: Add `pipelineSchedulerConfig` option.
- Updated dependencies [3bf5830]
  - @lynx-js/webpack-runtime-globals@0.0.4

## 0.5.5

### Patch Changes

- 8dd6cca: Revert "perf(webpack/template): make `generatingTemplate` async"([#493](https://github.com/lynx-wg/lynx-stack/pull/493)).

## 0.5.4

### Patch Changes

- 89248b7: Delay the generation of templates in development rebuild.
- bf9ec8c: Delete `main-thread.js` in production.

## 0.5.3

### Patch Changes

- 36f8e4c: Add `enableA11y` and `enableAccessibilityElement`.
- 84cbdfe: Integrate with `@lynx-js/tasm`.

## 0.5.2

### Patch Changes

- Updated dependencies [f5913e5]
  - @lynx-js/webpack-runtime-globals@0.0.3

## 0.1.1

### Patch Changes

- 36e140f: Add missing `enableReuseContext` flag

## 0.1.0

### Minor Changes

- 84e49f5: update @lynx-js/template-webpack-plugin
- d05e60b: chore: add more exports of template-webpack-plugin

### Patch Changes

- f1ddb5a: fix: return the correct entry chunk of background compilation
- Updated dependencies [6c31ddd]
- Updated dependencies [51d94d0]
- Updated dependencies [36e5ddb]
- Updated dependencies [6d05c70]
  - @lynx-js/css-serializer@0.1.0
  - @lynx-js/webpack-runtime-globals@0.0.2
