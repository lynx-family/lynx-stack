# @lynx-js/rspeedy

## 0.19.7

### Patch Changes

- Show readable expected types in configuration errors instead of internal Typia names. ([#4735](https://github.com/lynx-family/lynx-stack/pull/4735))

- Support projects using TypeScript 7 when loading `lynx.config.ts`. The register hook uses Node.js's built-in type stripping when available; otherwise it uses the TypeScript 7 synchronous compiler API, and only falls back to `ts-blank-space` for TypeScript 5 and 6 when the built-in stripper is unavailable. TypeScript 7.0 requires Node.js 22.13 or later; TypeScript 7.1 and later also work on older supported Node.js versions. The optional `typescript` peer dependency range is widened to `>=5.1.6 <7.2.0`. ([#4709](https://github.com/lynx-family/lynx-stack/pull/4709))

  Closes [#4060](https://github.com/lynx-family/lynx-stack/issues/4060).
- Updated dependencies []:
  - @lynx-js/rsbuild-plugin@0.4.1

## 0.19.6

### Patch Changes

- Updated dependencies [[`383dd3b`](https://github.com/lynx-family/lynx-stack/commit/383dd3bf133910fe30597223c20d1aeadcaf60d8), [`4235a73`](https://github.com/lynx-family/lynx-stack/commit/4235a733f740adf923271702e8e6b30295d4983d), [`c3a9e97`](https://github.com/lynx-family/lynx-stack/commit/c3a9e97cbf74737b448025e2cb947beb9a243aea)]:
  - @lynx-js/rsbuild-plugin@0.4.0

## 0.19.5

### Patch Changes

- Close the dev/preview server before exiting Rspeedy CLI and pause `process.stdin` in `@lynx-js/qrcode-rsbuild-plugin` CLI shortcuts so compiler `watchClose` hooks run cleanly on shutdown. ([#4596](https://github.com/lynx-family/lynx-stack/pull/4596))
- Updated dependencies [[`0682e07`](https://github.com/lynx-family/lynx-stack/commit/0682e070e94cfcbd48a895dc2bb77f2bc0a2a0c2)]:
  - @lynx-js/rsbuild-plugin@0.3.3

## 0.19.4

### Patch Changes

- Updated dependencies [[`d3dc35d`](https://github.com/lynx-family/lynx-stack/commit/d3dc35d3d0f63a457206d8f3e8b1debce2562110), [`461c02a`](https://github.com/lynx-family/lynx-stack/commit/461c02ad31db029fa9387f865cba39e5a2ef5aeb)]:
  - @lynx-js/rsbuild-plugin@0.3.2

## 0.19.3

### Patch Changes

- Updated dependencies [[`9628b4e`](https://github.com/lynx-family/lynx-stack/commit/9628b4e0930f129ed813fcfbf1462d70fe9b9e90)]:
  - @lynx-js/rsbuild-plugin@0.3.1

## 0.19.2

### Patch Changes

- Updated dependencies [[`740646d`](https://github.com/lynx-family/lynx-stack/commit/740646df22493f9a78c0929ff4113c176274098f), [`26b1129`](https://github.com/lynx-family/lynx-stack/commit/26b1129d76e4da997473a03665c1b6532032c284)]:
  - @lynx-js/rsbuild-plugin@0.3.0

## 0.19.1

### Patch Changes

- Upgrade Rspack to 2.3.4, which adds support for custom runtime modules in Rspack runtime mode. ([#4416](https://github.com/lynx-family/lynx-stack/pull/4416))
- Updated dependencies []:
  - @lynx-js/rsbuild-plugin@0.2.1

## 0.19.0

### Minor Changes

- Upgrade Rspack, Rsbuild, Rslib, and Rstest as one compatible toolchain. ([#4041](https://github.com/lynx-family/lynx-stack/pull/4041))

### Patch Changes

- Updated dependency `@rsbuild/core` to `2.3.3`. ([#4041](https://github.com/lynx-family/lynx-stack/pull/4041))
  Updated dependency `@rspack/lite-tapable` to `1.3.0`.
- Updated dependencies [[`7af903b`](https://github.com/lynx-family/lynx-stack/commit/7af903b087335b5ff07e30ecee6368651827373b), [`a15eef3`](https://github.com/lynx-family/lynx-stack/commit/a15eef3aafec495999f65f95d27c55a545bd44c1)]:
  - @lynx-js/rsbuild-plugin@0.2.0

## 0.18.6

### Patch Changes

- Support opt-in Rsbuild polyfills for Lynx builds. Install `core-js` in the application and set `output.polyfill` to `usage` or `entry` to enable them. ([#4257](https://github.com/lynx-family/lynx-stack/pull/4257))
- Updated dependencies [[`3ff5a02`](https://github.com/lynx-family/lynx-stack/commit/3ff5a0282f904f44fb1425e051a1251feeb87255)]:
  - @lynx-js/rsbuild-plugin@0.1.9

## 0.18.5

### Patch Changes

- Updated dependencies []:
  - @lynx-js/rsbuild-plugin@0.1.8

## 0.18.4

### Patch Changes

- Updated dependencies []:
  - @lynx-js/rsbuild-plugin@0.1.7

## 0.18.3

### Patch Changes

- Updated dependencies []:
  - @lynx-js/rsbuild-plugin@0.1.6

## 0.18.2

### Patch Changes

- Upgrade the bundled Rsdoctor packages from the 2.0 release candidate to 2.0.0. ([#4174](https://github.com/lynx-family/lynx-stack/pull/4174))
- Updated dependencies []:
  - @lynx-js/rsbuild-plugin@0.1.5

## 0.18.1

### Patch Changes

- Upgrade the built-in Rsdoctor to `@rsdoctor/core@2.0.0-rc.1`, which supports the same Node.js range as Rspeedy (`^20.19.0 || >=22.12.0`). `RSDOCTOR=true` automatically enables Rsdoctor 2.0, and manually registered plugins are preserved without duplicate injection. ([#4043](https://github.com/lynx-family/lynx-stack/pull/4043))

  `tools.rsdoctor` accepts legacy Rsdoctor 1.x fields and migrates them to the Rsdoctor 2.0 configuration. Rsdoctor 2 enables native graph collection and treemap visualization by default. Custom plugin registrations should import `RsdoctorRspackPlugin` from `@rsdoctor/core`.
- Updated dependencies []:
  - @lynx-js/rsbuild-plugin@0.1.4

## 0.18.0

### Minor Changes

- **BREAKING CHANGE**: Remove `entries` from `ExposedAPI`. Rspeedy never set it; `pluginQRCode` reads the entry points from the environments instead. ([#3971](https://github.com/lynx-family/lynx-stack/pull/3971))

- Stop defaulting `output.cssModules.localIdentName` to `[local]-[hash:base64:6]`, so Rspeedy follows the Rsbuild default of `[path][name]__[local]-[hash:base64:6]` in development. ([#3972](https://github.com/lynx-family/lynx-stack/pull/3972))

- Stop defaulting `dev.progressBar` to `true`, so Rspeedy follows the Rsbuild default and leaves the progress bar off. ([#3969](https://github.com/lynx-family/lynx-stack/pull/3969))

### Patch Changes

- Updated dependency `@rsdoctor/rspack-plugin` to `~1.6.4`. ([#3831](https://github.com/lynx-family/lynx-stack/pull/3831))

- Default `performance.profile` to `true` in `pluginLynx` when `DEBUG` includes `lynx`, `rsbuild`, `rspeedy` or `*`, to align with Rspeedy. ([#3973](https://github.com/lynx-family/lynx-stack/pull/3973))

- Write `stats.json` in chunks, so that a large project no longer fails with `RangeError: Invalid string length` when `performance.profile` is enabled. ([#3929](https://github.com/lynx-family/lynx-stack/pull/3929))

- Upgrade Rspack, Rsbuild, Rslib, and Rstest as one compatible toolchain, and emit inspected Rspeedy configurations as `.mjs` files. ([#3997](https://github.com/lynx-family/lynx-stack/pull/3997))
- Updated dependencies [[`f5779c6`](https://github.com/lynx-family/lynx-stack/commit/f5779c6364caba15152181baf7205a33b2037870), [`0cea2a3`](https://github.com/lynx-family/lynx-stack/commit/0cea2a3d34cb4dee019f0bc82ba07ef3a664ef23), [`c8a6aaf`](https://github.com/lynx-family/lynx-stack/commit/c8a6aafdde20972252898eae32da0aa385f31d6e)]:
  - @lynx-js/rsbuild-plugin@0.1.3

## 0.17.2

### Patch Changes

- Tell `initConfigs` which action the preview command is for. Without it Rsbuild does not know the action yet when the plugins are initialized, and skips every plugin's `apply` filter. ([#3843](https://github.com/lynx-family/lynx-stack/pull/3843))

  Leave the `dev.lazyCompilation` default to `@lynx-js/rsbuild-plugin`, which now applies it for the Rsbuild CLI too.
- Upgrade Rsbuild to 2.2.4 and fix CSS rule cloning with its stricter bundler chain types. ([#3885](https://github.com/lynx-family/lynx-stack/pull/3885))
- Updated dependencies [[`4cde2f4`](https://github.com/lynx-family/lynx-stack/commit/4cde2f42601fa58a6936481eb2f486c68ebd3f55), [`9a56957`](https://github.com/lynx-family/lynx-stack/commit/9a5695786d050b395e262e0964747aaa3eae69d7), [`c171d53`](https://github.com/lynx-family/lynx-stack/commit/c171d53a110e64062371357efef290fabf95dd9e), [`9b4693f`](https://github.com/lynx-family/lynx-stack/commit/9b4693f4277bf637fceaeb39022664f49428d4f2), [`958ffb4`](https://github.com/lynx-family/lynx-stack/commit/958ffb4d591f0c3be4affe7ffc2da97c3044c701)]:
  - @lynx-js/rsbuild-plugin@0.1.2

## 0.17.1

### Patch Changes

- Updated dependencies [[`cb0dcab`](https://github.com/lynx-family/lynx-stack/commit/cb0dcabd097f14b13fb298c76da539df5a66ec17)]:
  - @lynx-js/rsbuild-plugin@0.1.1

## 0.17.0

### Minor Changes

- **BREAKING CHANGE**: Remove `dev.client`. `websocketTransport` predates `LynxWebSocketModule`, the native module Lynx has shipped since 2.16, so HMR always resolves `@lynx-js/websocket` — the binding to it. ([#3684](https://github.com/lynx-family/lynx-stack/pull/3684))

- Add `performance` to the `pluginLynx` options, alongside `output`, and expose it on the config `pluginLynx` provides. Rspeedy maps its `performance.profile` onto it, so a plugin can read the option from the build engine instead of requiring Rspeedy to be the caller. `pluginReactLynx` reads it from there instead of requiring Rspeedy. ([#3691](https://github.com/lynx-family/lynx-stack/pull/3691))

- Update the Rstack toolchain: Rspack 2.2.2, Rsbuild 2.2.3, Rslib 1.0.0 and Rstest 0.11.12. ([#3793](https://github.com/lynx-family/lynx-stack/pull/3793))

- **BREAKING CHANGE**: Emit the intermediate files into `.lynx` instead of `.rspeedy`, since the directory is written by the Lynx build engine rather than by Rspeedy. The directory is no longer configurable: `output.distPath.intermediate` was documented as never read, and nothing else reads it now either. ([#3682](https://github.com/lynx-family/lynx-stack/pull/3682))

### Patch Changes

- Do not apply the Lynx build engine again when `pluginLynx` is registered on an environment rather than globally, which silently replaced the options it was given. ([#3695](https://github.com/lynx-family/lynx-stack/pull/3695))

- Enable `output.sourceMap.css` by default only in Lynx environments, so web builds no longer emit unused CSS `.map` files into the intermediate directory. ([#3747](https://github.com/lynx-family/lynx-stack/pull/3747))

- Accept `DEBUG=lynx` (and `lynx:*`, `lynx:template`) for the Lynx debug output and intermediates. It is the recommended form now that the plugins also run under Rslib and Rsbuild; `DEBUG=rspeedy` keeps working. ([#3735](https://github.com/lynx-family/lynx-stack/pull/3735))

- Honor `output.distPath.intermediate`. The Lynx build engine now resolves the intermediate directory, so the option is no longer ignored by the plugins that emit a Lynx bundle. ([#3676](https://github.com/lynx-family/lynx-stack/pull/3676))

- Write the bundle to disk during `dev` by default. A Lynx client reads it from disk as often as it reads it from the dev server, so the Lynx build engine now carries the default that only Rspeedy used to apply. ([#3680](https://github.com/lynx-family/lynx-stack/pull/3680))

- Use the Rspack `DevTool` type for `output.sourceMap.js`. It already covers the `'-debugids'` suffix, so Rspeedy no longer restates it. ([#3664](https://github.com/lynx-family/lynx-stack/pull/3664))

- Skip the built-in `pluginLynx` when one is already applied, so a user who needs to configure the Lynx build engine can apply `pluginLynx` themselves and have their options win. `@lynx-js/rspeedy` becomes an optional peer dependency of `pluginReactLynx` and `pluginQRCode`. ([#3661](https://github.com/lynx-family/lynx-stack/pull/3661))
- Updated dependencies [[`643a52d`](https://github.com/lynx-family/lynx-stack/commit/643a52d9aefb327ca5a090cb052fd9b08cefbba6), [`b854dec`](https://github.com/lynx-family/lynx-stack/commit/b854dec62d48a09f60abc0632ba541bbdffda31f), [`f743e12`](https://github.com/lynx-family/lynx-stack/commit/f743e123e058d8f97720b1ce8c4a3d6601c8f7be), [`9bbfe5d`](https://github.com/lynx-family/lynx-stack/commit/9bbfe5d6e5367fbbaacc0129559e7b1d823038ad), [`754ed35`](https://github.com/lynx-family/lynx-stack/commit/754ed35f8063c9333b75a7a7bbb264cb19c5cc51), [`ab041b7`](https://github.com/lynx-family/lynx-stack/commit/ab041b72bc0d93e22f542b5963e221b6bd3f39e8), [`0a52438`](https://github.com/lynx-family/lynx-stack/commit/0a524389500421bb07e6a69366879e453d5d1d09), [`c6f971a`](https://github.com/lynx-family/lynx-stack/commit/c6f971a31fc0c54b98458c01f8c39a0828fe198c), [`0c47383`](https://github.com/lynx-family/lynx-stack/commit/0c4738342365ed4670ec659df5ede683e5aa2529), [`b3c6045`](https://github.com/lynx-family/lynx-stack/commit/b3c604544f84f1c600fb42468b05f7d73c120ad3), [`08a36e3`](https://github.com/lynx-family/lynx-stack/commit/08a36e39a5ba336946335d55a29efba1750e65ad), [`abab087`](https://github.com/lynx-family/lynx-stack/commit/abab087d0a4ce2e993c2417ce7bbf17e585ac972), [`7850e1e`](https://github.com/lynx-family/lynx-stack/commit/7850e1edb6f02ef2d332b756cd6e1a6ae6584368), [`3ab5ba3`](https://github.com/lynx-family/lynx-stack/commit/3ab5ba3fb738c368cfca6b6a5fc8c4ea323de124), [`eaefef6`](https://github.com/lynx-family/lynx-stack/commit/eaefef64d9874a8236d99b8abe17978d803a02da), [`e2ac811`](https://github.com/lynx-family/lynx-stack/commit/e2ac811c48535672bb14e4662f38dbebf0276167), [`3d63331`](https://github.com/lynx-family/lynx-stack/commit/3d63331dc861bf3180f975ca54d4e7d9afd5eb70), [`32ba734`](https://github.com/lynx-family/lynx-stack/commit/32ba7347d1733eb4b2e19e95d7b7415ae78e23d2)]:
  - @lynx-js/rsbuild-plugin@0.1.0

## 0.16.5

### Patch Changes

- Move the debug metadata plugin from `@lynx-js/rspeedy` into `pluginLynx`. ([#3596](https://github.com/lynx-family/lynx-stack/pull/3596))

- Move `pluginDev` into `pluginLynx()`. ([#3364](https://github.com/lynx-family/lynx-stack/pull/3364))

- Move the cssnano-based CSS minimizer into `pluginLynx()`. ([#3364](https://github.com/lynx-family/lynx-stack/pull/3364))

- Move the `tools.htmlPlugin` default into `pluginLynx()`. ([#3364](https://github.com/lynx-family/lynx-stack/pull/3364))

- Move the `output.legalComments` default into `pluginLynx()`. ([#3364](https://github.com/lynx-family/lynx-stack/pull/3364))

- Read the bundle filename from the Rsbuild config instead of the Rspeedy API. ([#3570](https://github.com/lynx-family/lynx-stack/pull/3570))
- Updated dependencies [[`99ed745`](https://github.com/lynx-family/lynx-stack/commit/99ed7451d190cd18a45f78f731141994104a054b), [`0d10b79`](https://github.com/lynx-family/lynx-stack/commit/0d10b796d219e6f661709885d9ff2a4e61f4e65b), [`0d10b79`](https://github.com/lynx-family/lynx-stack/commit/0d10b796d219e6f661709885d9ff2a4e61f4e65b), [`0d10b79`](https://github.com/lynx-family/lynx-stack/commit/0d10b796d219e6f661709885d9ff2a4e61f4e65b), [`0d10b79`](https://github.com/lynx-family/lynx-stack/commit/0d10b796d219e6f661709885d9ff2a4e61f4e65b), [`92b54ed`](https://github.com/lynx-family/lynx-stack/commit/92b54edba5adea2a4ddd355c821ff25205273479), [`37497d5`](https://github.com/lynx-family/lynx-stack/commit/37497d58fe4e0762d687001d61181ec5e0e650b9)]:
  - @lynx-js/rsbuild-plugin@0.0.3

## 0.16.4

### Patch Changes

- Bind the default Rspeedy development server to an IP-family wildcard address while continuing to advertise a concrete local address. IPv6-only hosts now accept loopback connections through `localhost` in addition to connections through their detected network address. ([#3530](https://github.com/lynx-family/lynx-stack/pull/3530))

- Recover the HMR session after an update fails to apply. ([#3434](https://github.com/lynx-family/lynx-stack/pull/3434))

- Updated dependency `@rsbuild/core` to `2.1.10`. ([#3267](https://github.com/lynx-family/lynx-stack/pull/3267))
- Updated dependencies [[`1886fdf`](https://github.com/lynx-family/lynx-stack/commit/1886fdf5de9274666351705596e1f670e909fdd0), [`9bef0dd`](https://github.com/lynx-family/lynx-stack/commit/9bef0dd08ca42511961226eb5f0bec4b338f25bf)]:
  - @lynx-js/webpack-dev-transport@0.4.0
  - @lynx-js/web-rsbuild-server-middleware@0.24.1

## 0.16.3

### Patch Changes

- Updated dependencies [[`61fb7a7`](https://github.com/lynx-family/lynx-stack/commit/61fb7a7b49a1d3c625a02016bb15384c26651fef)]:
  - @lynx-js/rsbuild-plugin@0.0.2
  - @lynx-js/web-rsbuild-server-middleware@0.24.0

## 0.16.2

### Patch Changes

- Move `pluginChunkLoading`, `pluginOptimization`, `pluginResolve`, `pluginSourcemap`, `pluginSwc`, and `pluginTarget` into `pluginLynx()`. `@lynx-js/rspeedy` now depends on `@lynx-js/rsbuild-plugin`. ([#3301](https://github.com/lynx-family/lynx-stack/pull/3301))

- Minify `stats.json` and exclude module `reasons` to avoid invalid string length when building large projects ([#3239](https://github.com/lynx-family/lynx-stack/pull/3239))

- Updated dependencies [[`ae05f98`](https://github.com/lynx-family/lynx-stack/commit/ae05f984807079abb7a6574b3e083f33bbeec708), [`c1136da`](https://github.com/lynx-family/lynx-stack/commit/c1136da9ce58fc4b09ee7753d46e1b057740926d)]:
  - @lynx-js/rsbuild-plugin@0.0.1
  - @lynx-js/web-rsbuild-server-middleware@0.23.1

## 0.16.1

### Patch Changes

- Update `@rsdoctor/rspack-plugin` from `~1.5.6` to `~1.6.1` ([#3117](https://github.com/lynx-family/lynx-stack/pull/3117))

- Update `@rsbuild/core` from `2.1.4` to `2.1.7` ([#3071](https://github.com/lynx-family/lynx-stack/pull/3071))

- Update `@rsbuild/plugin-css-minimizer` from `2.0.0` to `2.0.1` ([#3067](https://github.com/lynx-family/lynx-stack/pull/3067))

- Widen the optional `typescript` peer dependency range from `5.1.6 - 5.9.x` to `5.1.6 - 6.0.x` so projects on TypeScript 6.0 are supported. ([#2976](https://github.com/lynx-family/lynx-stack/pull/2976))

- Updated dependencies [[`3897792`](https://github.com/lynx-family/lynx-stack/commit/38977927bf0229a330b5d4cf7bacc0a2bcb1bebc), [`d576431`](https://github.com/lynx-family/lynx-stack/commit/d576431db510756b9c2ac4dbedf0e0da6b10bc8b)]:
  - @lynx-js/debug-metadata-rsbuild-plugin@0.2.1
  - @lynx-js/web-rsbuild-server-middleware@0.23.0

## 0.16.0

### Minor Changes

- Upgrade Rsbuild v2.1.4 with Rspack v2.1.3. ([#2931](https://github.com/lynx-family/lynx-stack/pull/2931))

### Patch Changes

- Use the IPv4 loopback address for development asset URLs when no non-loopback IP address is available. ([#2973](https://github.com/lynx-family/lynx-stack/pull/2973))

- Fix dev server host resolution for generated asset prefixes. ([#2935](https://github.com/lynx-family/lynx-stack/pull/2935))

  Rspeedy now falls back from IPv4 to IPv6 when resolving the default dev host, keeps the configured server host when no local IP is found, and applies `server.host` updates from other plugins to the final dev asset prefix.

- Expose Lynx bundle routes to preview server hooks. ([#2930](https://github.com/lynx-family/lynx-stack/pull/2930))

  `onAfterStartPreviewServer` now receives the same Lynx bundle route entries as `onAfterStartDevServer`, so plugins can discover preview bundle entries from the `routes` parameter.

- Updated dependencies [[`34318ea`](https://github.com/lynx-family/lynx-stack/commit/34318ea3432b6484a383707458ed9c4ee19e2097), [`fec4237`](https://github.com/lynx-family/lynx-stack/commit/fec4237b2257455a40a68f33864fb713c147f7d4), [`2b5d83a`](https://github.com/lynx-family/lynx-stack/commit/2b5d83a4b8e3c1f5329de9d9fe7539d38e33e420), [`dc37d60`](https://github.com/lynx-family/lynx-stack/commit/dc37d603f5eb1b359a13f2b876d56e6f6efea64f)]:
  - @lynx-js/cache-events-webpack-plugin@0.2.0
  - @lynx-js/chunk-loading-webpack-plugin@0.4.1
  - @lynx-js/debug-metadata-rsbuild-plugin@0.2.0
  - @lynx-js/web-rsbuild-server-middleware@0.22.2

## 0.15.2

### Patch Changes

- Support enabling preact devtools in production via the `REACT_DEVTOOL` environment variable. ([#2880](https://github.com/lynx-family/lynx-stack/pull/2880))

  By default `@lynx-js/preact-devtools` is aliased away in production builds. Setting the `REACT_DEVTOOL` environment variable now:

  1. keeps a user-imported `@lynx-js/preact-devtools` from being stripped;
  2. defines `__REACT_DEVTOOL__`, which gates the dev-only runtime hooks devtools depends on (such as `injectLepusMethods`) so they also run in production;
  3. keeps function/class names during minification (`keep_fnames`/`keep_classnames`), which devtools needs to resolve component names (`type.name`) and to reconstruct the hook tree (it matches minified stack frames by function name).

  `@lynx-js/react/debug` remains development-only.

- Fix the `web` environment crashing in development because its main thread was bundled with the Rsbuild web HMR runtime. ([#2910](https://github.com/lynx-family/lynx-stack/pull/2910))

  Previously the `web` environment was compiled with `target: 'web'`, which makes Rsbuild inject its own HMR client (`@rsbuild/core/dist/client/hmr.js`). That client drives `__webpack_require__.hmrM`, which is implemented with `lynx.requireModuleAsync` — an API the web main thread does not provide — so hot updates crashed.

  The `web` environment now uses the same target and HMR entry as the `lynx` environment, going through Lynx's own HMR runtime instead of the Rsbuild web one.

- Updated dependencies [[`7a6577a`](https://github.com/lynx-family/lynx-stack/commit/7a6577a5b29db4020cbba22a911f712bafde7e66)]:
  - @lynx-js/debug-metadata-rsbuild-plugin@0.1.2
  - @lynx-js/web-rsbuild-server-middleware@0.22.1

## 0.15.1

### Patch Changes

- Add Rspeedy config types for `entry.dependOn` and `cssLoader.modules`. ([#2871](https://github.com/lynx-family/lynx-stack/pull/2871))

- Updated dependencies [[`cd195c1`](https://github.com/lynx-family/lynx-stack/commit/cd195c13fb3f6dd890562db1f2f3ca260b29f484)]:
  - @lynx-js/debug-metadata-rsbuild-plugin@0.1.1
  - @lynx-js/web-rsbuild-server-middleware@0.22.0

## 0.15.0

### Minor Changes

- Add unified `debug-metadata.json` per Lynx entry. ([#2642](https://github.com/lynx-family/lynx-stack/pull/2642))

  - New `@lynx-js/debug-metadata` schema package (zero-dep).
  - New `@lynx-js/debug-metadata-rsbuild-plugin` emits the file and serves `?field=…` queries in dev.
  - JS `//# sourceMappingURL=` and tasm `templateDebugUrl` repointed at the new endpoint.
  - `debug-info.json` no longer written to disk.
  - Auto-registered by Rspeedy — zero user config.

- Lower `let`/`const` to `var` in the build output for faster QuickJS parsing. The SWC `transform-block-scoping` pass is added to both the background and main-thread layers (on top of the existing target baseline), and rspack `output.environment.const` is set to `false` so bundler-generated runtime code also uses `var`. ([#2755](https://github.com/lynx-family/lynx-stack/pull/2755))

- Default `output.sourceMap.js` to `source-map` for `lynx` environments in production when the project leaves it unset. The production default was previously `false` (no JS source map), which left the emitted `debug-metadata.json` without source maps and made reverse-resolution of production errors impossible without manual config. Non-`lynx` environments (e.g. `web`) are unchanged, and any explicit `output.sourceMap` is respected. ([#2642](https://github.com/lynx-family/lynx-stack/pull/2642))

- refactor: set target to es2017 by default ([#2783](https://github.com/lynx-family/lynx-stack/pull/2783))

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

- **BREAKING CHANGE** ([#2603](https://github.com/lynx-family/lynx-stack/pull/2603))

  [Rsbuild v2](https://rsbuild.rs/guide/upgrade/v1-to-v2) deprecated `performance.chunkSplit`, so configure chunk splitting with Rspeedy's top-level `splitChunks` option instead. Rspeedy still accepts the old `performance.chunkSplit` shape as a deprecated compatibility path, but new configs should migrate:

  ```diff
  import { defineConfig } from '@lynx-js/rspeedy';

  export default defineConfig({
  -  performance: {
  -    chunkSplit: {
  -      strategy: 'single-vendor',
  -    },
  -  },
  +  splitChunks: {
  +    preset: 'single-vendor',
  +  },
  });
  ```

  Move aliases from `source.alias` to `resolve.alias`:

  ```diff
  import { defineConfig } from '@lynx-js/rspeedy';

  export default defineConfig({
  -  source: {
  -    alias: {
  -      '@': './src',
  -    },
  -  },
  +  resolve: {
  +    alias: {
  +      '@': './src',
  +    },
  +  },
  });
  ```

  The bundled Rspack/Rsbuild toolchain is updated to `@rspack/core` 2.0.6, `@rspack/cli` 2.0.6, `@rspack/dev-server` 2.0.3, and `@rsbuild/core` 2.0.11.

- Align Rspeedy, the QRCode plugin, and the Lynx bundle Rslib config Node.js engine metadata with Rsbuild v2 and Rslib requirements: Node.js 20.19+ or 22.12+. ([#2789](https://github.com/lynx-family/lynx-stack/pull/2789))

- In Lynx environments, all `.map` assets are removed before emit. ([#2804](https://github.com/lynx-family/lynx-stack/pull/2804))

- Express the SWC compilation baseline through `env` (a high `targets` plus an explicit `include` transform list) instead of `jsc.target`. The emitted build output is unchanged for existing projects. ([#2748](https://github.com/lynx-family/lynx-stack/pull/2748))

  Because `env` and `jsc.target` are mutually exclusive in SWC, `tools.swc.jsc.target` is no longer accepted and now throws a clear error. To downlevel specific syntax, add the corresponding transforms to `tools.swc.env.include` instead — they extend the base/background baseline (the main thread keeps its fixed es2019 baseline, matching the previous `jsc.target` behavior).

### Patch Changes

- Update the `tools.cssExtract` documentation example to use `CssExtractRspackPlugin` instead of the removed `CssExtractWebpackPlugin`. ([#2838](https://github.com/lynx-family/lynx-stack/pull/2838))

- Updated dependencies [[`a839d59`](https://github.com/lynx-family/lynx-stack/commit/a839d59b7f477a86f2cd10215d0b754264e54425), [`409594b`](https://github.com/lynx-family/lynx-stack/commit/409594b9c51bb0c13f01c7d3f16949b27ebfdced), [`e16f86c`](https://github.com/lynx-family/lynx-stack/commit/e16f86cfc6666dca3ede655e5e22b3d76dd17bf6), [`e0aa6a3`](https://github.com/lynx-family/lynx-stack/commit/e0aa6a3f4fc8ba848a3a41789b3775a46fea24dc), [`d08154d`](https://github.com/lynx-family/lynx-stack/commit/d08154dbb2fb34bdf69678b328c1c75cfc100326), [`409594b`](https://github.com/lynx-family/lynx-stack/commit/409594b9c51bb0c13f01c7d3f16949b27ebfdced), [`445c6c7`](https://github.com/lynx-family/lynx-stack/commit/445c6c77c227bb30ae4a92f8385518cf8b4b8bc2)]:
  - @lynx-js/debug-metadata-rsbuild-plugin@0.1.0
  - @lynx-js/cache-events-webpack-plugin@0.1.0
  - @lynx-js/chunk-loading-webpack-plugin@0.4.0
  - @lynx-js/webpack-dev-transport@0.3.0
  - @lynx-js/web-rsbuild-server-middleware@0.21.1

## 0.14.5

### Patch Changes

- Respect custom SWC target configuration in `lynx.config.js`, such as: ([#2654](https://github.com/lynx-family/lynx-stack/pull/2654))

  ```js
  import { defineConfig } from '@lynx-js/rspeedy'

  export default defineConfig({
    tools: {
      swc: {
        jsc: {
          target: 'es5',
        },
      },
    },
  })
  ```

- Updated dependencies []:
  - @lynx-js/web-rsbuild-server-middleware@0.21.0

## 0.14.4

### Patch Changes

- feat(qrcode): support get entry from api exposed from rspeedy.env.entries ([#2551](https://github.com/lynx-family/lynx-stack/pull/2551))

- Updated dependencies [[`ad1f90f`](https://github.com/lynx-family/lynx-stack/commit/ad1f90fc05bc634b22a27b17528f8736c1aba425)]:
  - @lynx-js/chunk-loading-webpack-plugin@0.3.4
  - @lynx-js/web-rsbuild-server-middleware@0.20.4
  - @lynx-js/cache-events-webpack-plugin@0.0.3

## 0.14.3

### Patch Changes

- add a `sourceMap.css` option to emit CSS sourcemaps. ([#2442](https://github.com/lynx-family/lynx-stack/pull/2442))

  By default, `sourceMap.css` is false. You can set it to true to emit CSS sourcemaps.

  ```js
  import { defineConfig } from '@lynx-js/rspeedy'

  export default defineConfig({
    output: {
      sourceMap: {
        css: true,
      },
    },
  })
  ```

- bump rsdoctor to 1.5.6 ([#2410](https://github.com/lynx-family/lynx-stack/pull/2410))

- Enable CSS source maps by default in Rspeedy output config. ([#2483](https://github.com/lynx-family/lynx-stack/pull/2483))

- Prefer physical routable IPv4 addresses over tunnel and link-local interfaces when resolving the dev host IP for generated preview and bundle URLs. ([#2409](https://github.com/lynx-family/lynx-stack/pull/2409))

- Updated dependencies []:
  - @lynx-js/web-rsbuild-server-middleware@0.20.3

## 0.14.2

### Patch Changes

- Updated dependencies []:
  - @lynx-js/web-rsbuild-server-middleware@0.20.2

## 0.14.1

### Patch Changes

- Updated dependencies []:
  - @lynx-js/web-rsbuild-server-middleware@0.20.1

## 0.14.0

### Minor Changes

- feat: add `Minify.mainThreadOptions` and `Minify.backgroundOptions` for thread-specific minifier. ([#2336](https://github.com/lynx-family/lynx-stack/pull/2336))

### Patch Changes

- Bump Rsbuild v1.7.4 with Rspack v1.7.10. ([#2384](https://github.com/lynx-family/lynx-stack/pull/2384))

- Updated dependencies []:
  - @lynx-js/web-rsbuild-server-middleware@0.20.0

## 0.13.6

### Patch Changes

- Rename Web Preview label to fix URL alignment ([#2355](https://github.com/lynx-family/lynx-stack/pull/2355))

- Updated dependencies [[`799fda8`](https://github.com/lynx-family/lynx-stack/commit/799fda8bc1cc14af2fd340eb806f5cfbac3c3fe3)]:
  - @lynx-js/cache-events-webpack-plugin@0.0.3
  - @lynx-js/web-rsbuild-server-middleware@0.19.9

## 0.13.5

### Patch Changes

- feat: opt-in the web platform's new binary output format ([#2281](https://github.com/lynx-family/lynx-stack/pull/2281))

  Introduce a new flag to enable the new binary output format.

  Currently it's an internal-use-only flag that will be removed in the future; set the corresponding environment variable to 'true' to enable it.

- Avoid generating `Rsbuild vundefined` in greeting message. ([#2275](https://github.com/lynx-family/lynx-stack/pull/2275))

- Updated dependencies []:
  - @lynx-js/web-rsbuild-server-middleware@0.19.8

## 0.13.4

### Patch Changes

- Bump ts-blank-space v0.7.0 ([#2238](https://github.com/lynx-family/lynx-stack/pull/2238))

- Bump Rsbuild v1.7.3 with Rspack v1.7.5. ([#2189](https://github.com/lynx-family/lynx-stack/pull/2189))

- Updated dependencies []:
  - @lynx-js/web-rsbuild-server-middleware@0.19.8

## 0.13.3

### Patch Changes

- Updated dependencies []:
  - @lynx-js/web-rsbuild-server-middleware@0.19.7

## 0.13.2

### Patch Changes

- Bump Rsbuild 1.7.2 with Rspack 1.7.1. ([#2136](https://github.com/lynx-family/lynx-stack/pull/2136))

## 0.13.1

### Patch Changes

- Updated dependencies []:
  - @lynx-js/web-rsbuild-server-middleware@0.19.6

## 0.13.0

### Minor Changes

- Bump Rsbuild v1.7.1 with Rspack v1.7.0. ([#2088](https://github.com/lynx-family/lynx-stack/pull/2088))

- **BREAKING CHANGE**: Remove the CLI version selector and the `--unmanaged` flag. ([#2093](https://github.com/lynx-family/lynx-stack/pull/2093))

  Rspeedy will no longer automatically attempt to use the locally installed version when the CLI is invoked.

  Please uninstall your globally installed version of Rspeedy:

  ```bash
  npm uninstall -g @lynx-js/rspeedy
  ```

### Patch Changes

- Updated dependencies []:
  - @lynx-js/web-rsbuild-server-middleware@0.19.5

## 0.12.5

### Patch Changes

- Updated dependencies []:
  - @lynx-js/web-rsbuild-server-middleware@0.19.4

## 0.12.4

### Patch Changes

- Updated dependencies []:
  - @lynx-js/web-rsbuild-server-middleware@0.19.3

## 0.12.3

### Patch Changes

- Support environment variants to enable multiple configurations for the same targets. ([#1969](https://github.com/lynx-family/lynx-stack/pull/1969))

- Updated dependencies []:
  - @lynx-js/web-rsbuild-server-middleware@0.19.2

## 0.12.2

### Patch Changes

- Bump Rsbuild v1.6.13 with Rspack v1.6.6. ([#1995](https://github.com/lynx-family/lynx-stack/pull/1995))

- Updated dependencies []:
  - @lynx-js/web-rsbuild-server-middleware@0.19.1

## 0.12.1

### Patch Changes

- Bump Rsbuild v1.6.9 with Rspack v1.6.5. ([#1967](https://github.com/lynx-family/lynx-stack/pull/1967))

- Updated dependencies []:
  - @lynx-js/web-rsbuild-server-middleware@0.19.0

## 0.12.0

### Minor Changes

- Bump Rsbuild v1.6.7 with Rspack v1.6.4. ([#1905](https://github.com/lynx-family/lynx-stack/pull/1905))

### Patch Changes

- Updated dependencies []:
  - @lynx-js/web-rsbuild-server-middleware@0.18.4

## 0.11.9

### Patch Changes

- Updated dependencies []:
  - @lynx-js/web-rsbuild-server-middleware@0.18.3

## 0.11.8

### Patch Changes

- feat: support web preview in rspeedy dev ([#1891](https://github.com/lynx-family/lynx-stack/pull/1891))

  - print URLs with labels

- Updated dependencies []:
  - @lynx-js/web-rsbuild-server-middleware@0.18.2

## 0.11.7

### Patch Changes

- Bump Rsbuild v1.5.17. ([#1889](https://github.com/lynx-family/lynx-stack/pull/1889))

- feat: support web preview in rspeedy dev ([#1893](https://github.com/lynx-family/lynx-stack/pull/1893))

  - support web preview in rspeedy dev (experimental)

- Updated dependencies []:
  - @lynx-js/web-rsbuild-server-middleware@0.18.1

## 0.11.6

### Patch Changes

- Should apply `dev.hmr` and `dev.liveReload` to Rsbuild config. ([#1882](https://github.com/lynx-family/lynx-stack/pull/1882))

- Support CLI flag `--root` to specify the root of the project. ([#1836](https://github.com/lynx-family/lynx-stack/pull/1836))

## 0.11.5

### Patch Changes

- Bump Rsbuild v1.5.13 with Rspack v1.5.8. ([#1849](https://github.com/lynx-family/lynx-stack/pull/1849))

## 0.11.4

### Patch Changes

- Bump Rsbuild v1.5.12 with Rspack v1.5.7. ([#1708](https://github.com/lynx-family/lynx-stack/pull/1708))

- Fix the "lynx.getJSModule is not a function" error on Web platform ([#1830](https://github.com/lynx-family/lynx-stack/pull/1830))

- Support `server.compress` ([#1799](https://github.com/lynx-family/lynx-stack/pull/1799))

- Support `server.cors` ([#1808](https://github.com/lynx-family/lynx-stack/pull/1808))

## 0.11.3

### Patch Changes

- Use `output.chunkLoading: 'lynx'` for `environments.web`. ([#1737](https://github.com/lynx-family/lynx-stack/pull/1737))

- Support `resolve.extensions` ([#1759](https://github.com/lynx-family/lynx-stack/pull/1759))

- Set the default value of `output.cssModules.localIdentName` to `[local]-[hash:base64:6]`. ([#1783](https://github.com/lynx-family/lynx-stack/pull/1783))

## 0.11.2

### Patch Changes

- Support `server.proxy`. ([#1745](https://github.com/lynx-family/lynx-stack/pull/1745))

- Support `command` and `env` parameters in the function exported by `lynx.config.js`. ([#1669](https://github.com/lynx-family/lynx-stack/pull/1669))

  ```js
  import { defineConfig } from '@lynx-js/rspeedy'

  export default defineConfig(({ command, env }) => {
    const isBuild = command === 'build'
    const isTest = env === 'test'

    return {
      output: {
        minify: !isTest,
      },
      performance: {
        buildCache: isBuild,
      },
    }
  })
  ```

- Support `resolve.dedupe`. ([#1671](https://github.com/lynx-family/lynx-stack/pull/1671))

  This is useful when having multiple duplicated packages in the bundle:

  ```js
  import { defineConfig } from '@lynx-js/rspeedy'

  export default defineConfig({
    resolve: {
      dedupe: ['tslib'],
    },
  })
  ```

- Support `resolve.aliasStrategy` for controlling priority between `tsconfig.json` paths and `resolve.alias` ([#1722](https://github.com/lynx-family/lynx-stack/pull/1722))

  ```js
  import { defineConfig } from '@lynx-js/rspeedy'

  export default defineConfig({
    resolve: {
      alias: {
        '@': './src',
      },
      // 'prefer-tsconfig' (default): tsconfig.json paths take priority
      // 'prefer-alias': resolve.alias takes priority
      aliasStrategy: 'prefer-alias',
    },
  })
  ```

- Bump Rsbuild v1.5.4 with Rspack v1.5.2. ([#1644](https://github.com/lynx-family/lynx-stack/pull/1644))

- Updated dependencies [[`d7c5da3`](https://github.com/lynx-family/lynx-stack/commit/d7c5da329caddfb12ed77159fb8b1b8f38717cff)]:
  - @lynx-js/chunk-loading-webpack-plugin@0.3.3
  - @lynx-js/cache-events-webpack-plugin@0.0.2

## 0.11.1

### Patch Changes

- Disable lazyCompilation by default. ([#1647](https://github.com/lynx-family/lynx-stack/pull/1647))

- Bump Rsbuild v1.5.2 with Rspack v1.5.1. ([#1624](https://github.com/lynx-family/lynx-stack/pull/1624))

- Add `output.dataUriLimit.*` for fine-grained control of asset inlining. ([#1648](https://github.com/lynx-family/lynx-stack/pull/1648))

  ```js
  import { defineConfig } from '@lynx-js/rspeedy'

  export default defineConfig({
    output: {
      dataUriLimit: {
        image: 5000,
        media: 0,
      },
    },
  })
  ```

## 0.11.0

### Minor Changes

- Deprecate `source.alias`, use `resolve.alias` instead. ([#1610](https://github.com/lynx-family/lynx-stack/pull/1610))

  Note that `resolve.alias` has **lower** priority than the deprecated `source.alias`.

- Bump Rsbuild v1.5.0 with Rspack v1.5.0. ([#1591](https://github.com/lynx-family/lynx-stack/pull/1591))

- **BREAKING CHANGE**: Remove the `./register` exports from `@lynx-js/rspeedy`. ([#1547](https://github.com/lynx-family/lynx-stack/pull/1547))

  This should not affect most users.

### Patch Changes

- Support `resolve.alias`. ([#1610](https://github.com/lynx-family/lynx-stack/pull/1610))

- Support `rspeedy build --watch` ([#1579](https://github.com/lynx-family/lynx-stack/pull/1579))

- Updated dependencies [[`d7d0b9b`](https://github.com/lynx-family/lynx-stack/commit/d7d0b9b94e219cd057c935d723775c82b10559a6), [`1952fc1`](https://github.com/lynx-family/lynx-stack/commit/1952fc1557e5abbdbdf4a2073fd3b6f64dd32c3c)]:
  - @lynx-js/cache-events-webpack-plugin@0.0.2
  - @lynx-js/chunk-loading-webpack-plugin@0.3.2

## 0.10.8

### Patch Changes

- Support caching Lynx native events when chunk splitting is enabled. ([#1370](https://github.com/lynx-family/lynx-stack/pull/1370))

  When `performance.chunkSplit.strategy` is not `all-in-one`, Lynx native events are cached until the BTS chunk is fully loaded and are replayed when that chunk is ready. The `firstScreenSyncTiming` flag will no longer change to `jsReady` anymore.

- Support exporting `Promise` and function in `lynx.config.ts`. ([#1590](https://github.com/lynx-family/lynx-stack/pull/1590))

- Fix missing `publicPath` using when `rspeedy dev --mode production`. ([#1310](https://github.com/lynx-family/lynx-stack/pull/1310))

- Updated dependencies [[`aaca8f9`](https://github.com/lynx-family/lynx-stack/commit/aaca8f91d177061c7b0430cc5cb21a3602897534)]:
  - @lynx-js/cache-events-webpack-plugin@0.0.1
  - @lynx-js/chunk-loading-webpack-plugin@0.3.1

## 0.10.7

### Patch Changes

- `output.inlineScripts` defaults to `false` when chunkSplit strategy is not `'all-in-one'` ([#1504](https://github.com/lynx-family/lynx-stack/pull/1504))

## 0.10.6

### Patch Changes

- Remove the experimental `provider` option. ([#1432](https://github.com/lynx-family/lynx-stack/pull/1432))

- Add `output.filename.wasm` and `output.filename.assets` options. ([#1449](https://github.com/lynx-family/lynx-stack/pull/1449))

- fix deno compatibility ([#1412](https://github.com/lynx-family/lynx-stack/pull/1412))

- Should call the `api.onCloseBuild` hook after the build finished. ([#1446](https://github.com/lynx-family/lynx-stack/pull/1446))

- Bump Rsbuild v1.4.15. ([#1423](https://github.com/lynx-family/lynx-stack/pull/1423))

- Support using function in `output.filename.*`. ([#1449](https://github.com/lynx-family/lynx-stack/pull/1449))

## 0.10.5

### Patch Changes

- Should support using `.js` extensions when loading configuration with Node.js [builtin type stripping](https://nodejs.org/api/typescript.html#type-stripping). ([#1407](https://github.com/lynx-family/lynx-stack/pull/1407))

## 0.10.4

### Patch Changes

- Bump Rsbuild v1.4.12 with Rspack v1.4.11. ([#1326](https://github.com/lynx-family/lynx-stack/pull/1326))

## 0.10.3

### Patch Changes

- Should be able to override `performance.profile` when `DEBUG=rspeedy`. ([#1307](https://github.com/lynx-family/lynx-stack/pull/1307))

## 0.10.2

### Patch Changes

- Bump Rsbuild v1.4.6 with Rspack v1.4.8. ([#1282](https://github.com/lynx-family/lynx-stack/pull/1282))

## 0.10.1

### Patch Changes

- Fix `rspeedy build --mode development` failed. ([#1252](https://github.com/lynx-family/lynx-stack/pull/1252))

- Bump Rsbuild v1.4.5 with Rspack v1.4.5 ([#1239](https://github.com/lynx-family/lynx-stack/pull/1239))

- Updated dependencies [[`0a3c89d`](https://github.com/lynx-family/lynx-stack/commit/0a3c89d5776009d1f32d444e77be834fa2b79645)]:
  - @lynx-js/webpack-dev-transport@0.2.0

## 0.10.0

### Minor Changes

- Bump Rsbuild v1.4.3 with Rspack v1.4.2. ([#1204](https://github.com/lynx-family/lynx-stack/pull/1204))

  See [Announcing Rspack 1.4](https://rspack.rs/blog/announcing-1-4) for more details.

- Deprecated `output.distPath.intermediate` ([#1154](https://github.com/lynx-family/lynx-stack/pull/1154))

  This option is never read and will be removed in the future version.

## 0.9.11

### Patch Changes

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

- docs: remove chunks: 'all' in comments ([#1168](https://github.com/lynx-family/lynx-stack/pull/1168))

## 0.9.10

## 0.9.9

### Patch Changes

- Set `optimization.emitOnErrors` when `DEBUG` is enabled. ([#1000](https://github.com/lynx-family/lynx-stack/pull/1000))

  This is useful for debugging PrimJS Syntax error.

## 0.9.8

### Patch Changes

- Fix the "SyntaxError: invalid redefinition of parameter name" error. ([#949](https://github.com/lynx-family/lynx-stack/pull/949))

  Remove the default `output.iife: false` from Rspack.

## 0.9.7

### Patch Changes

- The default value of `output.inlineScripts` should be `true`. ([#915](https://github.com/lynx-family/lynx-stack/pull/915))

- Updated dependencies [[`c210b79`](https://github.com/lynx-family/lynx-stack/commit/c210b79319cf014c89c2215f5e0940163eccfa1e)]:
  - @lynx-js/chunk-loading-webpack-plugin@0.3.0

## 0.9.6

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

- Bump Rsbuild v1.3.21 with Rspack v1.3.11. ([#863](https://github.com/lynx-family/lynx-stack/pull/863))

- Updated dependencies [[`5b67bde`](https://github.com/lynx-family/lynx-stack/commit/5b67bde8a7286b9dcc727c9707cf83020bb5abfa)]:
  - @lynx-js/chunk-loading-webpack-plugin@0.2.1

## 0.9.5

### Patch Changes

- Support `source.preEntry`. ([#750](https://github.com/lynx-family/lynx-stack/pull/750))

  Add a script before the entry file of each page. This script will be executed before the page code.
  It can be used to execute global logics, such as injecting polyfills, setting global styles, etc.

  example：

  ```js
  import { defineConfig } from '@lynx-js/rspeedy'
  export default defineConfig({
    source: {
      preEntry: './src/polyfill.ts',
    },
  })
  ```

- Bump Rsbuild v1.3.20 with Rspack v1.3.10. ([#799](https://github.com/lynx-family/lynx-stack/pull/799))

- Add `callerName` option to `createRspeedy`. ([#757](https://github.com/lynx-family/lynx-stack/pull/757))

  It can be accessed by Rsbuild plugins through [`api.context.callerName`](https://rsbuild.rs/api/javascript-api/instance#contextcallername), and execute different logic based on this identifier.

  ```js
  export const myPlugin = {
    name: 'my-plugin',
    setup(api) {
      const { callerName } = api.context

      if (callerName === 'rslib') {
        // ...
      } else if (callerName === 'rspeedy') {
        // ...
      }
    },
  }
  ```

- Support `performance.buildCache`. ([#766](https://github.com/lynx-family/lynx-stack/pull/766))

- Updated dependencies [[`fbc4fbb`](https://github.com/lynx-family/lynx-stack/commit/fbc4fbbdb572ad7128a33dc06e8d8a026d18e388)]:
  - @lynx-js/webpack-dev-transport@0.1.3

## 0.9.4

### Patch Changes

- Bump Rsbuild v1.3.17 with Rspack v1.3.9. ([#708](https://github.com/lynx-family/lynx-stack/pull/708))

- Support `performance.profile`. ([#691](https://github.com/lynx-family/lynx-stack/pull/691))

- Support CLI flag `--mode` to specify the build mode. ([#723](https://github.com/lynx-family/lynx-stack/pull/723))

- Enable native Rsdoctor plugin by default. ([#688](https://github.com/lynx-family/lynx-stack/pull/688))

  Set `tools.rsdoctor.experiments.enableNativePlugin` to `false` to use the old JS plugin.

  ```js
  import { defineConfig } from '@lynx-js/rspeedy'

  export default defineConfig({
    tools: {
      rsdoctor: {
        experiments: {
          enableNativePlugin: false,
        },
      },
    },
  })
  ```

  See [Rsdoctor - 1.0](https://rsdoctor.dev/blog/release/release-note-1_0#-faster-analysis) for more details.

- Bump Rsbuild v1.3.14 with Rspack v1.3.8. ([#630](https://github.com/lynx-family/lynx-stack/pull/630))

## 0.9.3

### Patch Changes

- Bump Rsbuild v1.3.11 with Rspack v1.3.6. ([#594](https://github.com/lynx-family/lynx-stack/pull/594))

## 0.9.2

### Patch Changes

- Support CLI option `--no-env` to disable loading of `.env` files ([#483](https://github.com/lynx-family/lynx-stack/pull/483))

- Bump Rsbuild v1.3.8 with Rspack v1.3.5. ([#579](https://github.com/lynx-family/lynx-stack/pull/579))

## 0.9.1

### Patch Changes

- Bump Rsbuild v1.3.5 with Rspack v1.3.3. ([#467](https://github.com/lynx-family/lynx-stack/pull/467))

## 0.9.0

### Minor Changes

- Bundle Rspeedy with Rslib for faster start-up times. ([#395](https://github.com/lynx-family/lynx-stack/pull/395))

  This would be a **BREAKING CHANGE** for using [global version of Rspeedy](https://lynxjs.org/rspeedy/cli#using-the-global-rspeedy-version).

  Please ensure that you update your globally installed version of Rspeedy:

  ```bash
  npm install --global @lynx-js/rspeedy@latest
  ```

- Bump Rsbuild v1.3.2 with Rspack v1.3.1 ([#446](https://github.com/lynx-family/lynx-stack/pull/446))

- **BREAKING CHANGE**: Added explicit TypeScript peer dependency requirement of 5.1.6 - 5.8.x. ([#480](https://github.com/lynx-family/lynx-stack/pull/480))

  This formalizes the existing TypeScript version requirement in `peerDependencies` (marked as optional since it is only needed for TypeScript configurations). The actual required TypeScript version has not changed.

  Note: This may cause installation to fail if you have strict peer dependency checks enabled.

  Node.js v22.7+ users can bypass TypeScript installation using `--experimental-transform-types` or `--experimental-strip-types` flags. Node.js v23.6+ users don't need any flags. See [Node.js - TypeScript](https://nodejs.org/api/typescript.html) for details.

### Patch Changes

- Support CLI flag `--base` to specify the base path of the server. ([#387](https://github.com/lynx-family/lynx-stack/pull/387))

- Support CLI flag `--environment` to specify the name of environment to build ([#462](https://github.com/lynx-family/lynx-stack/pull/462))

- Select the most appropriate network interface. ([#457](https://github.com/lynx-family/lynx-stack/pull/457))

  This is a port of [webpack/webpack-dev-server#5411](https://github.com/webpack/webpack-dev-server/pull/5411).

- Support Node.js v23.6+ native TypeScript. ([#481](https://github.com/lynx-family/lynx-stack/pull/481))

  See [Node.js - TypeScript](https://nodejs.org/api/typescript.html) for more details.

- Support CLI flag `--env-mode` to specify the env mode to load the `.env.[mode]` file. ([#453](https://github.com/lynx-family/lynx-stack/pull/453))

- Support `dev.hmr` and `dev.liveReload`. ([#458](https://github.com/lynx-family/lynx-stack/pull/458))

- Updated dependencies [[`df63722`](https://github.com/lynx-family/lynx-stack/commit/df637229e8dafda938aba73e10f3c8d95afc7dce), [`df63722`](https://github.com/lynx-family/lynx-stack/commit/df637229e8dafda938aba73e10f3c8d95afc7dce)]:
  - @lynx-js/chunk-loading-webpack-plugin@0.2.0

## 0.8.7

### Patch Changes

- Support using `-debugids` in `output.sourceMap.js`. ([#342](https://github.com/lynx-family/lynx-stack/pull/342))

  See [Source Map Debug ID Proposal](https://github.com/tc39/ecma426/blob/main/proposals/debug-id.md) for more details.

- Use `chunkLoading: 'import-scripts'` for Web platform ([#352](https://github.com/lynx-family/lynx-stack/pull/352))

- Support `output.distPath.*`. ([#366](https://github.com/lynx-family/lynx-stack/pull/366))

  See [Rsbuild - distPath](https://rsbuild.rs/config/output/dist-path) for all available options.

- Support `performance.printFileSize` ([#336](https://github.com/lynx-family/lynx-stack/pull/336))

  Whether to print the file sizes after production build.

## 0.8.6

### Patch Changes

- Support `dev.progressBar` ([#307](https://github.com/lynx-family/lynx-stack/pull/307))

  Whether to display progress bar during compilation.

  Defaults to `true`.

- support load `.env` file by default ([#233](https://github.com/lynx-family/lynx-stack/pull/233))

- Support `server.strictPort` ([#303](https://github.com/lynx-family/lynx-stack/pull/303))

  When a port is occupied, Rspeedy will automatically increment the port number until an available port is found.

  Set strictPort to true and Rspeedy will throw an exception when the port is occupied.

## 0.8.5

### Patch Changes

- Bump Rsdoctor v1.0.0. ([#250](https://github.com/lynx-family/lynx-stack/pull/250))

## 0.8.4

### Patch Changes

- Bump Rsbuild v1.2.19 with Rspack v1.2.8 ([#168](https://github.com/lynx-family/lynx-stack/pull/168))

- Add `mergeRspeedyConfig` function for merging multiple Rspeedy configuration object. ([#169](https://github.com/lynx-family/lynx-stack/pull/169))

- Bump Rsdoctor v1.0.0-rc.0 ([#186](https://github.com/lynx-family/lynx-stack/pull/186))

- Support configure the base path of the server. ([#196](https://github.com/lynx-family/lynx-stack/pull/196))

  By default, the base path of the server is `/`, and users can access lynx bundle through `http://<host>:<port>/main.lynx.bundle`
  If you want to access lynx bundle through `http://<host>:<port>/foo/main.lynx.bundle`, you can change `server.base` to `/foo`

  example:

  ```js
  import { defineConfig } from '@lynx-js/rspeedy'
  export default defineConfig({
    server: {
      base: '/dist',
    },
  })
  ```

- Updated dependencies [[`b026c8b`](https://github.com/lynx-family/lynx-stack/commit/b026c8bdcbf7bdcda73e170477297213b447d876)]:
  - @lynx-js/webpack-dev-transport@0.1.2

## 0.8.3

### Patch Changes

- Support NPM provenance. ([#30](https://github.com/lynx-family/lynx-stack/pull/30))

- Fix error "'wmic' is not recognized as an internal or external command" ([#91](https://github.com/lynx-family/lynx-stack/pull/91))

- Bump Rsbuild v1.2.15 with Rspack v1.2.7. ([#44](https://github.com/lynx-family/lynx-stack/pull/44))

- Updated dependencies [[`c617453`](https://github.com/lynx-family/lynx-stack/commit/c617453aea967aba702967deb2916b5c883f03bb)]:
  - @lynx-js/chunk-loading-webpack-plugin@0.1.7
  - @lynx-js/webpack-dev-transport@0.1.1
  - @lynx-js/websocket@0.0.4

## 0.8.2

### Patch Changes

- 1abf8f0: feat(rspeedy): support generateStatsFile
- 1abf8f0: Bump Rsbuild v1.2.11 with Rspack v1.2.3

## 0.8.1

### Patch Changes

- 2d15b44: fix: default value of output.filename changes to be `[name].[platform].bundle`.
- 2c88797: Disable tree-shaking in development.
- 1472918: Remove `output.minify.jsOptions.exclude`.
- 9da942e: Fix HMR connection lost after restart development server.
- Updated dependencies [9da942e]
  - @lynx-js/webpack-dev-transport@0.1.0

## 0.8.0

### Minor Changes

- 3319e0f: **BREAKING CHANGE**: Use `cssnano` by default.

  We enable CSS minification in v0.7.0 and use Lightning CSS by default.
  But there are cases that Lightning CSS produce CSS that cannot be used in Lynx.

  Now, the default CSS minifier is switched to `cssnano` using `@rsbuild/plugin-css-minimizer`.

  You can switch to other tools by using:

  ```js
  import { defineConfig } from '@lynx-js/rspeedy'
  import {
    CssMinimizerWebpackPlugin,
    pluginCssMinimizer,
  } from '@rsbuild/plugin-css-minimizer'

  export default defineConfig({
    plugins: [
      pluginCssMinimizer({
        pluginOptions: {
          minify: CssMinimizerWebpackPlugin.esbuildMinify,
          minimizerOptions: {
            /** Custom options */
          },
        },
      }),
    ],
  })
  ```

  See [@rsbuild/plugin-css-minimizer](https://github.com/rspack-contrib/rsbuild-plugin-css-minimizer) for details.

- 3319e0f: **BREAKING CHANGE**: Remove `output.minify.cssOptions`.

  You can use custom options with [@rsbuild/plugin-css-minimizer](https://github.com/rspack-contrib/rsbuild-plugin-css-minimizer):

  ```js
  import { defineConfig } from '@lynx-js/rspeedy'
  import { pluginCssMinimizer } from '@rsbuild/plugin-css-minimizer'

  export default defineConfig({
    plugins: [
      pluginCssMinimizer({
        pluginOptions: {
          minimizerOptions: {
            /** Custom options */
          },
        },
      }),
    ],
  })
  ```

## 0.7.1

### Patch Changes

- 58607e4: Correct the handling of `dev.assetPrefix` to ensure it accurately reflects the `server.port` when the specified port is already in use.

## 0.7.0

### Minor Changes

- e2e23e2: Deprecated `output.filename.template`, use `output.filename.bundle` instead.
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

- 525554c: **BREAKING CHANGE**: Bump ts-blank-space to ^0.6.0.

  Drop support for legacy module namespaces, see [microsoft/TypeScript#51825](https://github.com/microsoft/TypeScript/issues/51825) for details.

### Patch Changes

- 59bba00: Bump Rsbuild v1.2.7 with Rspack v1.2.3.
- a589e2e: Add `output.minify.css` and `output.minify.cssOptions`.
- 6de1176: feat(rspeedy/core): Introduce `source.assetsInclude` to allow the inclusion of additional files to be processed as static assets

## 0.6.0

### Minor Changes

- 2f5c499: Bump Rsbuild v1.2.4 with Rspack v1.2.2

### Patch Changes

- 5ead4b8: Support `type: 'reload-server'` in `dev.watchFiles`.

  - The default `type: 'reload-page'` will reload the Lynx page when it detects changes in the specified files.
  - The new `type: 'reload-server'` will restart the development server when it detects changes in the specified files.

  ```js
  import { defineConfig } from '@lynx-js/rspeedy'

  export default defineConfig({
    dev: {
      watchFiles: [
        {
          type: 'reload-server',
          paths: ['public/**/*.txt'],
        },
        {
          type: 'reload-page',
          paths: ['public/**/*.json'],
        },
      ],
    },
  })
  ```

- be9b003: Add `source.exclude`.
- 2643477: Add `performance.removeConsole`.

## 0.5.10

### Patch Changes

- Updated dependencies [65ecd41]
  - @lynx-js/chunk-loading-webpack-plugin@0.1.6

## 0.5.9

### Patch Changes

- cb337de: Add `source.decorators`.

  You may use `source.decorators.version: '2022-03'` for using Stage 3 decorator proposal.

  Or use `source.decorators.version: 'legacy'` for using TypeScript's `experimentalDecorators: true`.

  See [How does this proposal compare to other versions of decorators?](https://github.com/tc39/proposal-decorators?tab=readme-ov-file#how-does-this-proposal-compare-to-other-versions-of-decorators) for details.

  - @lynx-js/chunk-loading-webpack-plugin@0.1.5

## 0.5.8

### Patch Changes

- 30096c9: Exclude minify for `template.js` of lazy bundle to avoid build error.
- Updated dependencies [0067512]
  - @lynx-js/chunk-loading-webpack-plugin@0.1.4

## 0.5.7

### Patch Changes

- 80a892c: Bump Rsbuild v1.1.13.

## 0.5.6

### Patch Changes

- ee6ed69: Bump Rsbuild v1.1.12 with Rspack v1.1.8.
- 8f91e6c: Add `exit` to plugin api.

## 0.5.5

### Patch Changes

- 9279ce1: Bump Rsbuild v1.1.10 with Rspack v1.1.6.
