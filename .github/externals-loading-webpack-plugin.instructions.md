---
applyTo: "packages/webpack/externals-loading-webpack-plugin/**"
---

Keep `ExternalsLoadingPlugin` focused on consuming finalized `externals` maps and generating runtime loading code. Do not bake project-specific preset expansion or filesystem-backed dev serving into this low-level plugin; those concerns belong in higher-level Rsbuild integrations such as `pluginExternalBundle`. It is acceptable for this low-level plugin to resolve a relative `bundlePath` against the runtime `publicPath`, because that stays within generic bundler/runtime behavior instead of Rspeedy-specific URL inference.

Keep synchronous and asynchronous section evaluation tied to module imports rather than runtime startup; prefetching a bundle must not eagerly execute its section before preceding synchronous initialization imports. Preserve host-injected exports and writable cached values, and defer shared-section aliases without triggering their primary loader during startup. Cache the Promise itself for asynchronous externals, including rejected Promises, so repeated or concurrent imports do not reload a section. Deferring imports does not serialize asynchronous sibling modules; an initializer that awaits another module needs an explicit dependency when its completion is required. Test actual execution order with the source plugin, including a component external imported after a local initializer.

Keep runtime-code generation choices in named local expressions rather than nested multiline template interpolations so source-level coverage can attribute their exercised branches. Validate coverage through the root Rstest configuration used by CI, and verify generated bundle output is unchanged when refactoring these expressions.

The plugin's source is covered by Rstest, not Vitest. Keep its exact source path excluded from Vitest's untested-file sweep: V8 otherwise reports zero-hit template interpolation and continuation lines that Istanbul does not consider executable, producing false misses when Codecov merges the reports. Do not exclude the source from Rstest coverage or lower the coverage threshold.

When external loading mode is selected at runtime, compile consuming externals with promise semantics in both branches and resolve subpath exports only after the namespace is available. Keep boolean configurations unchanged. Runtime predicates must be standalone functions without build-time closures, and ReactLynx external-bundle producers must await the mounted namespace as well.

For runtime-selected synchronous loading, invoke the loader inside a Promise executor so loading stays synchronous while thrown errors become cached rejected Promises. Runtime predicate examples shared with web must select asynchronous loading for `platform: "web"`.

Fetch all external bundles on first import and share the fetch across imports and sections. Initialize the fetch handler on first then() or wait(), preserving synchronous values and asynchronous Promises, including runtime-selected loading modes. Validate fetch timing by executing compiled entry and dynamic imports in both layers.

Serialize runtime URL resolvers as standalone functions without build-time closures. Preserve the native fetchBundle handler for string results so synchronous wait() remains available; only Promise URL results need an asynchronous chain. Keep fixed URLs and bundlePath on the existing loading path.

Keep the default synchronous external bundle timeout aligned with ReactLynx lazy bundle loading at 5 seconds. External plugin `timeout` options are expressed in milliseconds and must be converted to seconds for the native handler's `wait()`. Preserve explicit per-external and plugin-level overrides.

For ReactLynx empty first screens, verify that the main thread evaluates the external component section before applying the background patch. A deferred getter or a successful bundle request alone does not establish snapshot registration. Cover the rendered component and a follow-up interaction, and check that sibling entries do not load the component.
