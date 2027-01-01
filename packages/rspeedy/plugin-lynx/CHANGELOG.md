# @lynx-js/rsbuild-plugin

## 0.4.1

### Patch Changes

- Updated dependencies [[`7e8e4e0`](https://github.com/lynx-family/lynx-stack/commit/7e8e4e06d2373b50dd1b14690a798952fec59477), [`d0f13cd`](https://github.com/lynx-family/lynx-stack/commit/d0f13cdd9670edf1738e845f3df98743658a70fd), [`0862cd7`](https://github.com/lynx-family/lynx-stack/commit/0862cd76a5e9482b4aa4598449f49193db56c9c1)]:
  - @lynx-js/lynx-xml@0.6.0
  - @lynx-js/web-rsbuild-server-middleware@0.33.0
  - @lynx-js/template-webpack-plugin@0.17.2

## 0.4.0

### Minor Changes

- Enable `pluginIslands()` to build inline and external LynXML Islands with a declarative `<page>`. A static page needs no script. Main scripts must assign `module.exports.create` or call `registerIsland(factory)`. The generic LynXML loader reports an error for pages without a configured transform. The generated renderer passes the instance's view as `context.root` to the LynXML render method and removes it on disposal, including after a failed mount. Existing hosts can load rebuilt bundles without a runtime upgrade. ([#4637](https://github.com/lynx-family/lynx-stack/pull/4637))

### Patch Changes

- Allow LynXML page transforms to select resources before loading and independently transform the merged script for each thread. ([#4653](https://github.com/lynx-family/lynx-stack/pull/4653))

- Support multiple scripts per thread and multiple styles in LynXML bundles. Inline and external scripts share declarations in thread order, including repeated `src` tags. Styles preserve cascade order. ([#4649](https://github.com/lynx-family/lynx-stack/pull/4649))
- Updated dependencies [[`497b1fa`](https://github.com/lynx-family/lynx-stack/commit/497b1fada3ad64d53b9a18a2c09d066cb218ef7e), [`b77bf08`](https://github.com/lynx-family/lynx-stack/commit/b77bf087a4a9385d9c1823ea867a3183b954e366), [`0600351`](https://github.com/lynx-family/lynx-stack/commit/0600351107bf9b5e38eb0191e46327d941b2b215), [`c4627e2`](https://github.com/lynx-family/lynx-stack/commit/c4627e202fe00f2f81b79aadd30ca8112c2b338c), [`4235a73`](https://github.com/lynx-family/lynx-stack/commit/4235a733f740adf923271702e8e6b30295d4983d), [`4c74064`](https://github.com/lynx-family/lynx-stack/commit/4c74064dff0578d52a926c949ab75d943a17fe44), [`c3a9e97`](https://github.com/lynx-family/lynx-stack/commit/c3a9e97cbf74737b448025e2cb947beb9a243aea)]:
  - @lynx-js/debug-metadata-rsbuild-plugin@0.2.6
  - @lynx-js/template-webpack-plugin@0.17.1
  - @lynx-js/lynx-xml@0.5.0
  - @lynx-js/web-rsbuild-server-middleware@0.32.0

## 0.3.3

### Patch Changes

- Parse an optional top-level `<page>` element tree in `@lynx-js/lynx-xml`: ([#4562](https://github.com/lynx-family/lynx-stack/pull/4562))

  - `@lynx-js/lynx-xml`: Tokenize `<page>` subtrees with `htmlparser2` (XML mode) and decode entities with `entities/decode`, exposing the parsed AST as `result.page` with UTF-16 `offset` on every node and attribute. Allow omitting `<script thread="main">` when `<page>` is present.
    - **Type change (0.x breaking for existing TypeScript callers)**: `LynxXMLParseSuccess` is now a discriminated union (`type` instead of `interface`, so `interface X extends LynxXMLParseSuccess` no longer compiles and `result.mainThreadScript` is `string | undefined` unless narrowed). Callers that do not handle `<page>` should guard with `if (result.page !== undefined) { ... return; }` (or narrow on `if (result.page === undefined)`) to recover `result.mainThreadScript: string`.
  - `@lynx-js/rsbuild-plugin`: Explicitly reject `<page>` until lowering support lands.
- Updated dependencies [[`b49af4d`](https://github.com/lynx-family/lynx-stack/commit/b49af4d4f8be3abd9059641804baa1c2ff14d193), [`689bb01`](https://github.com/lynx-family/lynx-stack/commit/689bb01a2cba539b8492f0a020da14f79051fdd8), [`890be25`](https://github.com/lynx-family/lynx-stack/commit/890be25c4f0ecfde23cab5fe34fee414b708525a), [`9ede30e`](https://github.com/lynx-family/lynx-stack/commit/9ede30ecd55259f7e5212366c363f8c3e329d747), [`00c691f`](https://github.com/lynx-family/lynx-stack/commit/00c691f07494554848aa12e9f5e2c7926b49e308), [`4032d6b`](https://github.com/lynx-family/lynx-stack/commit/4032d6bf53b525d44693e2d4a06285a3005e2ea4), [`31dca31`](https://github.com/lynx-family/lynx-stack/commit/31dca31c8ca0d02bd07f0e970ddf177880e02265), [`b9aa6ca`](https://github.com/lynx-family/lynx-stack/commit/b9aa6ca026640647b8955bfc711e7d9306b066ef), [`0682e07`](https://github.com/lynx-family/lynx-stack/commit/0682e070e94cfcbd48a895dc2bb77f2bc0a2a0c2), [`640115d`](https://github.com/lynx-family/lynx-stack/commit/640115deb3db9508f4f1dd0b7955d9282292cdcb), [`1563c98`](https://github.com/lynx-family/lynx-stack/commit/1563c98d41851006849e2eb443f2a21cd7318794), [`de74310`](https://github.com/lynx-family/lynx-stack/commit/de743105278bf532b70c98be0983a566de4ccafe)]:
  - @lynx-js/cache-events-webpack-plugin@0.2.7
  - @lynx-js/template-webpack-plugin@0.17.0
  - @lynx-js/lynx-xml@0.4.0
  - @lynx-js/web-rsbuild-server-middleware@0.31.0
  - @lynx-js/chunk-loading-webpack-plugin@0.4.4
  - @lynx-js/runtime-wrapper-webpack-plugin@0.2.7

## 0.3.2

### Patch Changes

- Use the engine version declared by direct LynXML entries when encoding an external bundle. Fail the build if entries in the same bundle declare different versions. ([#4547](https://github.com/lynx-family/lynx-stack/pull/4547))

- Apply the LynXML root `config` to single-entry Native and Web external bundles. For multi-entry bundles, move page options to `pluginLynxConfig` in the Rslib configuration. ([#4561](https://github.com/lynx-family/lynx-stack/pull/4561))
- Updated dependencies [[`757cdee`](https://github.com/lynx-family/lynx-stack/commit/757cdeef3251b84949b1dc428e6eb7732392e36e), [`002d66c`](https://github.com/lynx-family/lynx-stack/commit/002d66cd0c33248872db6b1215f3c473aebd4b30), [`122a95a`](https://github.com/lynx-family/lynx-stack/commit/122a95aeb763df3eed48da4eff0f0f3334ed6374)]:
  - @lynx-js/cache-events-webpack-plugin@0.2.6
  - @lynx-js/lynx-xml@0.3.0
  - @lynx-js/template-webpack-plugin@0.16.13
  - @lynx-js/web-rsbuild-server-middleware@0.30.0

## 0.3.1

### Patch Changes

- Warn when an inline LynXML resource declares a different engine version from its host. Hosts using an older `@lynx-js/rsbuild-plugin` without LynXML document lookup skip this check. All hosts compile inline resources with the host bundle’s configured engine version. ([#4544](https://github.com/lynx-family/lynx-stack/pull/4544))
- Updated dependencies [[`bd35c07`](https://github.com/lynx-family/lynx-stack/commit/bd35c073c86a06d48b4f805449e524217e34a4a7), [`d228380`](https://github.com/lynx-family/lynx-stack/commit/d22838033a9be749f03958e099d81ceea7f5e437), [`42cfe4d`](https://github.com/lynx-family/lynx-stack/commit/42cfe4d41adc9ffc72089f1be6f3f217fc8a0124)]:
  - @lynx-js/cache-events-webpack-plugin@0.2.5
  - @lynx-js/debug-metadata-rsbuild-plugin@0.2.5
  - @lynx-js/lynx-xml@0.2.0
  - @lynx-js/web-rsbuild-server-middleware@0.29.0
  - @lynx-js/template-webpack-plugin@0.16.12

## 0.3.0

### Minor Changes

- Support LynXML source entries in external bundles built with pluginLynx. ([#4447](https://github.com/lynx-family/lynx-stack/pull/4447))
  Preserve the scope of minified main-thread external scripts when loading them into a host page.

### Patch Changes

- Support inline Island entries compiled into the current host or external Rslib bundle. Configure LynXML ([#4481](https://github.com/lynx-family/lynx-stack/pull/4481))
  resources through `pluginIslands({ inline })` and reference them by ID, without
  importing XML as JavaScript or fetching a separate bundle. Preserve first-frame
  rendering, background readiness and independent instance lifecycles. External
  entries retain their exports and include the inline resources' styles. Registries
  stay local to each bundled Island runtime so independent bundles can reuse names.
- Updated dependencies [[`b97866d`](https://github.com/lynx-family/lynx-stack/commit/b97866d3bc9874360f8a557d5a86f28c5507c2db)]:
  - @lynx-js/debug-metadata-rsbuild-plugin@0.2.4
  - @lynx-js/web-rsbuild-server-middleware@0.28.0
  - @lynx-js/template-webpack-plugin@0.16.11

## 0.2.1

### Patch Changes

- Updated dependencies [[`04df63c`](https://github.com/lynx-family/lynx-stack/commit/04df63cde670db0399e8628fa58438855b36d628)]:
  - @lynx-js/template-webpack-plugin@0.16.10
  - @lynx-js/web-rsbuild-server-middleware@0.27.0

## 0.2.0

### Minor Changes

- Upgrade Rspack, Rsbuild, Rslib, and Rstest as one compatible toolchain. ([#4041](https://github.com/lynx-family/lynx-stack/pull/4041))

- Build Element PAPI applications directly from Rsbuild `source.entry` with `pluginLynx()` when the environment has no DSL template entries. A single page entry compiles for both threads with the `__MAIN_THREAD__` and `__BACKGROUND__` macros. Vanilla entries keep hot updates disabled and support native and Web encoding. ([#4374](https://github.com/lynx-family/lynx-stack/pull/4374))

  Direct entries use the template encoder and runtime wrapper's existing default engine version, `3.2`. DSL plugins retain their own version configuration.

  Remove the Vanilla plugin from the workspace and upgrade list. Declare the page through `source.entry` and use thread macros to select its setup functions.

  Keep Vanilla fallback and DSL template assembly independent per environment. Report a conflict when an environment contains both layered and unlayered entries. Reject unsupported runtime, shared, or async chunk layouts instead of emitting incomplete thread bundles.

### Patch Changes

- Updated dependencies [[`ad2fdda`](https://github.com/lynx-family/lynx-stack/commit/ad2fdda99c1e18576736c7b4e138cc41f087d45a), [`7af903b`](https://github.com/lynx-family/lynx-stack/commit/7af903b087335b5ff07e30ecee6368651827373b)]:
  - @lynx-js/cache-events-webpack-plugin@0.2.4
  - @lynx-js/template-webpack-plugin@0.16.9
  - @lynx-js/web-rsbuild-server-middleware@0.26.9

## 0.1.9

### Patch Changes

- Support opt-in Rsbuild polyfills for Lynx builds. Install `core-js` in the application and set `output.polyfill` to `usage` or `entry` to enable them. ([#4257](https://github.com/lynx-family/lynx-stack/pull/4257))
- Updated dependencies [[`3119da7`](https://github.com/lynx-family/lynx-stack/commit/3119da7fd238c3df7d9df0f24909255b1c556008)]:
  - @lynx-js/cache-events-webpack-plugin@0.2.3
  - @lynx-js/web-rsbuild-server-middleware@0.26.8
  - @lynx-js/template-webpack-plugin@0.16.8

## 0.1.8

### Patch Changes

- Updated dependencies [[`a5159b3`](https://github.com/lynx-family/lynx-stack/commit/a5159b333471d821daf2c1707a0cffd4411bc301)]:
  - @lynx-js/template-webpack-plugin@0.16.7
  - @lynx-js/web-rsbuild-server-middleware@0.26.7

## 0.1.7

### Patch Changes

- Updated dependencies [[`70bcdf5`](https://github.com/lynx-family/lynx-stack/commit/70bcdf519a83fb2792fcc65ff739d893e96ecdc6), [`7d498ae`](https://github.com/lynx-family/lynx-stack/commit/7d498aece52a20e77abc19e2a4579333861c11da)]:
  - @lynx-js/chunk-loading-webpack-plugin@0.4.3
  - @lynx-js/webpack-dev-transport@0.4.1
  - @lynx-js/web-rsbuild-server-middleware@0.26.6
  - @lynx-js/template-webpack-plugin@0.16.6
  - @lynx-js/cache-events-webpack-plugin@0.2.2
  - @lynx-js/runtime-wrapper-webpack-plugin@0.2.6

## 0.1.6

### Patch Changes

- Updated dependencies [[`f3a9192`](https://github.com/lynx-family/lynx-stack/commit/f3a91921e53784b8255e5eda230ee8602648499e)]:
  - @lynx-js/template-webpack-plugin@0.16.5
  - @lynx-js/runtime-wrapper-webpack-plugin@0.2.5
  - @lynx-js/web-rsbuild-server-middleware@0.26.5

## 0.1.5

### Patch Changes

- Updated dependencies [[`16b45de`](https://github.com/lynx-family/lynx-stack/commit/16b45defdc76e822086b5207c0c290d51224da0e)]:
  - @lynx-js/template-webpack-plugin@0.16.4
  - @lynx-js/web-rsbuild-server-middleware@0.26.4

## 0.1.4

### Patch Changes

- Updated dependencies []:
  - @lynx-js/web-rsbuild-server-middleware@0.26.3
  - @lynx-js/template-webpack-plugin@0.16.3

## 0.1.3

### Patch Changes

- Default `output.dataUriLimit` to 2 KiB to align with Rspeedy. ([#3953](https://github.com/lynx-family/lynx-stack/pull/3953))

- Default `environments` to `{ lynx: {} }` when none is configured, aligned with Rspeedy. The Rsbuild templates no longer set it. ([#3954](https://github.com/lynx-family/lynx-stack/pull/3954))

- Default `performance.profile` to `true` in `pluginLynx` when `DEBUG` includes `lynx`, `rsbuild`, `rspeedy` or `*`, to align with Rspeedy. ([#3973](https://github.com/lynx-family/lynx-stack/pull/3973))
- Updated dependencies [[`b5241dd`](https://github.com/lynx-family/lynx-stack/commit/b5241dd52770e97cb9bc5f08d9aa3bdbf7be9ce8), [`c5809d0`](https://github.com/lynx-family/lynx-stack/commit/c5809d097d6cd3c29ba8a140288fce0846b60b2c), [`4c453b9`](https://github.com/lynx-family/lynx-stack/commit/4c453b9ed1c58860f96cde9c4e91722f5d145470)]:
  - @lynx-js/template-webpack-plugin@0.16.2
  - @lynx-js/web-rsbuild-server-middleware@0.26.2

## 0.1.2

### Patch Changes

- Fix `dev.assetPrefix` set by another plugin being replaced with the dev server address. It was resolved from the original user config only, so a plugin pointing the Lynx client at a proxy or a tunnel had its value silently discarded. ([#3897](https://github.com/lynx-family/lynx-stack/pull/3897))

- Turn Rsbuild's lazy compilation off for a Lynx build, which cannot run the proxy module it serves in place of a dynamic import. ([#3843](https://github.com/lynx-family/lynx-stack/pull/3843))

  Apply the dev plugin to `rsbuild preview` as well, so it prints the bundle URLs and resolves `dev.assetPrefix` to an address a device can reach. Rspeedy never needed this because it initializes its plugins before the action is known, which leaves the plugin's `apply` filter out of the picture.
- Fix the CSS output defaults overwriting the values another plugin had already set. `output.distPath.css`, `output.filename.css` and `output.legalComments` were merged per environment at the default hook order, so under the Rspeedy CLI, where `pluginLynx` is applied after user plugins, a plugin's value was silently discarded. ([#3865](https://github.com/lynx-family/lynx-stack/pull/3865))

- Use the active Rsbuild environments and their resolved entries when printing dev server URLs. This fixes startup failures when `--environment` excludes an environment declared in the configuration. ([#3901](https://github.com/lynx-family/lynx-stack/pull/3901))

- Fix the CSS source map default overwriting the value another plugin had already set. `output.sourceMap.css` was enabled per environment at the default hook order, so under the Rspeedy CLI, where `pluginLynx` is applied after user plugins, a plugin's value was silently discarded. ([#3866](https://github.com/lynx-family/lynx-stack/pull/3866))
- Updated dependencies [[`b900a78`](https://github.com/lynx-family/lynx-stack/commit/b900a78a43914adf2aae60849e2d6433be5eb797), [`2150f25`](https://github.com/lynx-family/lynx-stack/commit/2150f254528a5a575a6e3148b47ef422386f444e)]:
  - @lynx-js/template-webpack-plugin@0.16.1
  - @lynx-js/debug-metadata-rsbuild-plugin@0.2.3
  - @lynx-js/web-rsbuild-server-middleware@0.26.1

## 0.1.1

### Patch Changes

- Build an external bundle without a DSL plugin using `pluginLynx` alone. It now registers the runtime wrapper and the encoder a bundle needs to be loadable, and `defineExternalBundleRslibConfig` falls back to its own exported `LAYERS` when no DSL exposes them. ([#3814](https://github.com/lynx-family/lynx-stack/pull/3814))

## 0.1.0

### Minor Changes

- **BREAKING CHANGE**: Remove `dev.client`. `websocketTransport` predates `LynxWebSocketModule`, the native module Lynx has shipped since 2.16, so HMR always resolves `@lynx-js/websocket` — the binding to it. ([#3684](https://github.com/lynx-family/lynx-stack/pull/3684))

- Add `performance` to the `pluginLynx` options, alongside `output`, and expose it on the config `pluginLynx` provides. Rspeedy maps its `performance.profile` onto it, so a plugin can read the option from the build engine instead of requiring Rspeedy to be the caller. `pluginReactLynx` reads it from there instead of requiring Rspeedy. ([#3691](https://github.com/lynx-family/lynx-stack/pull/3691))

- **BREAKING CHANGE**: Emit the intermediate files into `.lynx` instead of `.rspeedy`, since the directory is written by the Lynx build engine rather than by Rspeedy. The directory is no longer configurable: `output.distPath.intermediate` was documented as never read, and nothing else reads it now either. ([#3682](https://github.com/lynx-family/lynx-stack/pull/3682))

### Patch Changes

- Do not apply the Lynx build engine again when `pluginLynx` is registered on an environment rather than globally, which silently replaced the options it was given. ([#3695](https://github.com/lynx-family/lynx-stack/pull/3695))

- Enable `output.sourceMap.css` by default only in Lynx environments, so web builds no longer emit unused CSS `.map` files into the intermediate directory. ([#3747](https://github.com/lynx-family/lynx-stack/pull/3747))

- Accept `DEBUG=lynx` (and `lynx:*`, `lynx:template`) for the Lynx debug output and intermediates. It is the recommended form now that the plugins also run under Rslib and Rsbuild; `DEBUG=rspeedy` keeps working. ([#3735](https://github.com/lynx-family/lynx-stack/pull/3735))

- Honor `output.filename.css`, `output.distPath.css`, `output.legalComments`, `output.sourceMap.js` and `dev.assetPrefix` when they are set on an environment. `pluginLynx` used to read them from the root of the config only and silently replaced a per-environment value with its own default. ([#3768](https://github.com/lynx-family/lynx-stack/pull/3768))

- Declare the build host as an optional peer dependency. `@rsbuild/core` covers a plain Rsbuild build, and `@lynx-js/rspeedy` covers an Rspeedy one, so whichever host is installed is version-checked. ([#3678](https://github.com/lynx-family/lynx-stack/pull/3678))

- Add `pluginLynx({ output: { minify } })` for the per-thread minifier options. They are merged on top of the ones Rspeedy tunnels through the Rsbuild config, and the Lynx options take precedence. ([#3662](https://github.com/lynx-family/lynx-stack/pull/3662))

- Honor `output.distPath.intermediate`. The Lynx build engine now resolves the intermediate directory, so the option is no longer ignored by the plugins that emit a Lynx bundle. ([#3676](https://github.com/lynx-family/lynx-stack/pull/3676))

- Write the bundle to disk during `dev` by default. A Lynx client reads it from disk as often as it reads it from the dev server, so the Lynx build engine now carries the default that only Rspeedy used to apply. ([#3680](https://github.com/lynx-family/lynx-stack/pull/3680))

- Add `pluginLynx({ dev: { client: { websocketTransport } } })` for the module that provides the `WebSocket` used by HMR. It takes precedence over the one Rspeedy tunnels through the Rsbuild config. ([#3663](https://github.com/lynx-family/lynx-stack/pull/3663))

- Stop `rspeedy preview` from repeating the bundle path in the URLs it prints. The bundle path is now resolved once, in `server.printUrls`, instead of being written into the server routes that Rsbuild appends to every printed URL. ([#3779](https://github.com/lynx-family/lynx-stack/pull/3779))

- The minify options come from `pluginLynx` now; `output.minify` only decides whether to minify at all. `pluginLynx` applies them per environment, so `output.minify: true` on an environment no longer drops them (part of #3723). ([#3731](https://github.com/lynx-family/lynx-stack/pull/3731))

- Apply the Lynx build engine to `rslib` builds: module resolution, SWC transforms, bundler target, output, minification (JS and CSS), source maps and debug metadata now match an application build. The plugins that load or serve a bundle stay off, since `rslib` assembles its own. ([#3696](https://github.com/lynx-family/lynx-stack/pull/3696))

- `pluginReactLynx` registers the encoders and the background runtime wrapper for every caller, and `WebEncodePlugin` routes the custom sections of a bundle without a root into the slots the web runtime reads. `@lynx-js/lynx-bundle-rslib-config` only sets the template plugin and the main-thread wrapper up now. ([#3744](https://github.com/lynx-family/lynx-stack/pull/3744))

- Print the dev and preview server URLs from each environment's own entries and `dev.assetPrefix`, instead of crossing the root `source.entry`/`dev.assetPrefix` with every environment. ([#3461](https://github.com/lynx-family/lynx-stack/pull/3461))

- Expose `Symbol.for('LynxTemplatePlugin')` from `pluginLynx` instead of from each DSL plugin, so the plugins that tap the template hooks work with the build engine alone. ([#3675](https://github.com/lynx-family/lynx-stack/pull/3675))
- Updated dependencies [[`d716bd9`](https://github.com/lynx-family/lynx-stack/commit/d716bd9b5520e1b92be22f529ac8fd56197c7466), [`c21cddd`](https://github.com/lynx-family/lynx-stack/commit/c21cddd0b75290330b6891f041db63ee5b28f492), [`f743e12`](https://github.com/lynx-family/lynx-stack/commit/f743e123e058d8f97720b1ce8c4a3d6601c8f7be), [`cdceffc`](https://github.com/lynx-family/lynx-stack/commit/cdceffc6f3fb9ac7b5ce1f48b7edb53c7788c057), [`6da3e18`](https://github.com/lynx-family/lynx-stack/commit/6da3e189f58637e14318782c176ed5970b59f75d), [`754ed35`](https://github.com/lynx-family/lynx-stack/commit/754ed35f8063c9333b75a7a7bbb264cb19c5cc51), [`5637926`](https://github.com/lynx-family/lynx-stack/commit/5637926c579bac5e9b78a02b982b1110cf4421d4), [`eaefef6`](https://github.com/lynx-family/lynx-stack/commit/eaefef64d9874a8236d99b8abe17978d803a02da), [`c21cddd`](https://github.com/lynx-family/lynx-stack/commit/c21cddd0b75290330b6891f041db63ee5b28f492), [`0be26e9`](https://github.com/lynx-family/lynx-stack/commit/0be26e91d362041d1b0f568d15828d92f0ed2a6d), [`32ba734`](https://github.com/lynx-family/lynx-stack/commit/32ba7347d1733eb4b2e19e95d7b7415ae78e23d2)]:
  - @lynx-js/cache-events-webpack-plugin@0.2.1
  - @lynx-js/template-webpack-plugin@0.16.0
  - @lynx-js/debug-metadata-rsbuild-plugin@0.2.2
  - @lynx-js/web-rsbuild-server-middleware@0.26.0
  - @lynx-js/chunk-loading-webpack-plugin@0.4.2

## 0.0.3

### Patch Changes

- Move the debug metadata plugin from `@lynx-js/rspeedy` into `pluginLynx`. ([#3596](https://github.com/lynx-family/lynx-stack/pull/3596))

- Move `pluginDev` into `pluginLynx()`. ([#3364](https://github.com/lynx-family/lynx-stack/pull/3364))

- Move the cssnano-based CSS minimizer into `pluginLynx()`. ([#3364](https://github.com/lynx-family/lynx-stack/pull/3364))

- Move the `tools.htmlPlugin` default into `pluginLynx()`. ([#3364](https://github.com/lynx-family/lynx-stack/pull/3364))

- Move the `output.legalComments` default into `pluginLynx()`. ([#3364](https://github.com/lynx-family/lynx-stack/pull/3364))

- Add `PLUGIN_LYNX_NAME` so plugins can tell whether `pluginLynx` is applied. ([#3576](https://github.com/lynx-family/lynx-stack/pull/3576))

- Alias `@rspack/core/hot/log.js` and `@rspack/core/hot/log-apply-result.js`, which `@lynx-js/webpack-dev-transport` imports without declaring `@rspack/core`. Development builds failed to resolve them on any package manager that does not hoist `@rspack/core`, such as npm and Yarn. ([#3577](https://github.com/lynx-family/lynx-stack/pull/3577))
- Updated dependencies []:
  - @lynx-js/web-rsbuild-server-middleware@0.25.0

## 0.0.2

### Patch Changes

- Move `pluginOutput` and `pluginMinify` into `pluginLynx()`. ([#3391](https://github.com/lynx-family/lynx-stack/pull/3391))

## 0.0.1

### Patch Changes

- Initial release. ([#3283](https://github.com/lynx-family/lynx-stack/pull/3283))

- Move `pluginChunkLoading`, `pluginOptimization`, `pluginResolve`, `pluginSourcemap`, `pluginSwc`, and `pluginTarget` into `pluginLynx()`. `@lynx-js/rspeedy` now depends on `@lynx-js/rsbuild-plugin`. ([#3301](https://github.com/lynx-family/lynx-stack/pull/3301))
