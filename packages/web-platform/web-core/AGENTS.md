# Web Core WASM

This package (`packages/web-platform/web-core`) is the high-performance core of the Lynx Web Platform, implemented primarily in Rust and compiled to WebAssembly (WASM). It handles computation-intensive tasks and facilitates the interaction between the Lynx runtime and the browser DOM.

## Overview

The `web-core` package bridges the gap between Lynx's native-like architecture and the web platform. Its primary responsibilities include:

1. **CSS Processing**: High-performance tokenization and transformation of Lynx-specific CSS (e.g., `rpx` units, `linear` layout) into standard Web CSS.
2. **Template Management**: efficient binary serialization (`encode`) and deserialization (`decode`) of style templates using `rkyv`.
3. **Main Thread Runtime**: Managing the state of Lynx elements, DOM manipulation, and event handling on the main thread.
4. **Background Thread Service (BTS)**: Hosting the Lynx logic (React/JavaScript) in a Web Worker to ensure UI responsiveness.

## Architecture & Modules

The codebase is structured into three main layers: the **Rust Core** (`src`), the **Client Runtime** (`ts/client`), and the **Encoder** (`ts/encode`).

### 1. Rust Core (`src`)

The Rust code forms the logic backbone, compiled into WASM.

- **`main_thread`**: The core runtime logic.
  - **`MainThreadWasmContext`**: The central state holder. It manages the DOM tree, element metadata, template instances, and event configuration.
  - **`element_apis`**: Implements the logic for manipulating elements.
    - **`element_data.rs`**: Stores per-element metadata (`LynxElementData`), including CSS IDs, component IDs, and datasets.
    - **`event_apis.rs`**: Handles event registration and dispatching (both standard events and "worklet" events).
    - **`style_apis.rs`**: Provides style manipulation APIs, utilizing `CSSProperty::from_id`.
  - **`js_binding`**: Defines the `RustMainthreadContextBinding` to expose these Rust methods to JavaScript.

- **`style_transformer`**: Transforms Lynx CSS into Web CSS using the strongly-typed `CSSProperty` enum for efficiency. Handles `rpx` unit resolution (via `token_transformer`) and complex property rules.
- **`template`**: Encodes and decodes the style sections of binary templates. The schema (`RawStyleInfo`) is in the `web-core-style-info` crate.
- **`../web-core-style-info`** (crate `web-core-style-info`): The wire types of the `StyleInfo` and `CustomSectionsStyleInfo` sections and their `rkyv` serialization. It has no dependency on web-core, so that other crates can read the sections too. The order and types of the fields and the enum discriminants are the wire format of published bundles: do not change them.
  - **`raw_style_info.rs`**, **`raw_style_info_map.rs`**: `RawStyleInfo` and `RawStyleInfoMap`.
  - **`css_property.rs`**: Defines the `CSSProperty` enum (u16 IDs) and shared `ParsedDeclaration` struct. Uses `rkyv` instead of `serde`. Unknown properties are treated homogeneously.
  - **`css_tokenizer`**: A CSS tokenizer ported from `css-tree`, fully compliant with CSS Syntax Level 3. web-core re-exports it.
  - **`validation.rs`**: `check_style_info` and `check_style_info_map`, for sections from untrusted bytes.
  - Features: `encode` derives `rkyv::Serialize` (enabled by web-core's `encode`), `wasm-bindgen` exports the builders to JS (always enabled by web-core), `validation` adds the checked reading (not enabled by web-core, which reads the sections unchecked). Without `wasm-bindgen` the crate must not depend on `wasm-bindgen` or `js-sys`.
- **`leo_asm`**: Defines "Leo Assembly" opcodes (e.g., `CreateElement`, `SetAttribute`) used to efficiently reconstruct DOM trees from templates.
- **`utils`**: General purpose utilities.
  - **`hyphenate_style_name.rs`**: Converts camelCase style names to kebab-case (e.g., `backgroundColor` -> `background-color`). **Note**: Assumes no `ms` vendor prefix.

### 2. Client Runtime (`ts/client`)

TypeScript bindings that load the WASM module and build the browser environment.

- **`ts/animax.ts`**: Opt-in side-effect entry for `@lynx-js/web-core/animax`. It imports `@lynx-js/animax` without making it part of the default Web Core bundle graph.
- **`ts/cdp/`**: Opt-in browser-side mocked Chrome DevTools Protocol entry for `@lynx-js/web-core/cdp` (`DOM`, `CSS`, `Overlay`, `Page`). Never imported by `ts/client/`, keeping default bundle overhead at zero bytes. Uses `<lynx-view>` content-viewport-relative coordinates, a single unified `nodeId`/`backendNodeId` map, Region Capture (`CropTarget.fromElement` + `track.cropTo`) cropped to `<lynx-view>`, and `TemplateManager.decodeMarkupStyles` + `set_inline_styles_in_str` + native CSSOM without loading `@lynx-js/css-serializer` on the main thread.

#### Main Thread (`ts/client/mainthread`)

Handles DOM rendering and user interaction.

- **`LynxView.ts`**: The `<lynx-view>` custom element. It initializes the `LynxViewInstance` and acts as the entry point.
- **`pageWorkerGroup.ts`**: Finds the background worker for `lynx-group-scope="page"`. A same-origin top-level page owns a dedicated worker. Otherwise, the frames use a `SharedWorker` with a random name, which they look up in each other.
- `ts/client/mainthread/TemplateManager.ts`: Manages template loading and processing. a dedicated `decode.worker.js` to parse binary templates off-main-thread.
- `src/template/template_sections/style_info`: Contains the encoding (`style_info_encoder.rs`) and decoding (`style_info_decoder.rs`) logic for styles, whose schema is in `web-core-style-info`.
- `src/main_thread/style_manager.rs`: Manages styles, handles CSS selector logic and CSS OG style updates.
- **`elementAPIs/createElementAPI.ts`**: A JavaScript facade over the Wasm `MainThreadWasmContext`. It provides methods like `__CreateElement` and `__SetAttribute` that bridge JS calls to the underlying Rust logic.
- **`elementAPIs/WASMJSBinding.ts`**: Mocks or proxies the Wasm binding for testing or non-Wasm environments.

#### Decode Worker (`ts/client/decodeWorker`)

Loads template bundles and posts their sections to the main thread.

- **`decode.worker.ts`**: The worker. `handleStream` reads a binary bundle section by section; JSON artifacts and Lynx XML have their own functions.
- **`types.ts`**: The messages between the page and the worker. `MainMessage<Raw>` takes the labels a load lists in `rawSections`, whose `data` is then a `Uint8Array`.

The worker is also published, as an experimental API, for another package that brings its own page side. `@lynx-js/web-core/decode-worker` is the worker entry, to be imported as the body of a module `Worker`. `@lynx-js/web-core/decode-worker/client` (`decodeWorker/client.ts`) has the messages, the section labels and the dispatch of the `fetch` event (see "Fetch event" below); it does not import `TemplateManager` or the Wasm module. `LoadTemplateMessage.rawSections` lists the sections to post as their bytes with the configuration read so far. The `init` message, which gives the worker its Wasm module, is not exported, so a load from such a package must list `StyleInfo`. A JSON artifact has no section bytes and fails with `rawSections`.

#### Background Thread (`ts/client/background`)

Runs the application logic (BTS).

- **`startBackgroundThread.ts`**: Bootstraps the background worker, establishing RPC with the main thread.
- **`createNativeApp.ts`**: Creates the `NativeApp` interface, which mimics the native Lynx environment for the application code. It proxies commands (like `createElement`) to the main thread via RPC.
- **`crossThreadHandlers/createGetFields.ts`**: Bridges `NodesRef.fields()` to `registerGetFieldsHandler.ts` on the main thread for `id`, `dataset`, and `tag`, returning `{ data, status }` to lynx-core.
- **`createAnimationFrame.ts`**: Implements `requestAnimationFrame`. Shared workers have no animation frames, so there it uses those of the card's page via RPC.
- **`createBackgroundLynx.ts`**: Sets up the global `lynx` object in the worker.

The worker is also published for other runtimes that bring their own main thread. `@lynx-js/web-core/background` is the worker entry (`background/index.ts`), to be imported as the body of a module `Worker`; it needs the `@lynx-js/lynx-core` peer dependency. `@lynx-js/web-core/endpoints` (`ts/client/endpoints.ts`) has the RPC endpoints and, as types only, their payloads and the `WorkerStartMessage` to post to the worker. The page talks to it with `Rpc` from `@lynx-js/web-worker-rpc`. Neither entry imports the code of `ts/client/mainthread`.

### 3. Server Runtime (`ts/server`)

TypeScript bindings for Server-Side Rendering (SSR).

- **`wasm.ts`**: Loads the server-specific Wasm binary.
- **`elementAPIs/createElementAPI.ts`**: Implements `ElementPAPIs` and returns the `wasmContext` for the server, using `MainThreadServerContext` to generate HTML strings instead of manipulating DOM.

### 4. Encoder (`ts/encode`)

Build-time utilities.

- **`encodeCSS.ts`**: Uses the `encode` feature of the Wasm module to serialize CSS ASTs into binary format during the build process.
- **`webEncoder.ts`**: Assembles the sections of a web bundle. A custom section tagged `encoding: 'CSS'` is taken out of the JSON `CustomSections` section and encoded by `encodeCSSMap` into the `CustomSectionsStyleInfo` section (label `7`): an `rkyv` `RawStyleInfoMap` (`raw_style_info_map.rs`) keyed by section name, each value a `RawStyleInfo` holding the rule list under css id `0`. The section is only written when such a custom section exists. The decoders (`decode.worker.ts`, `ts/server/decode.ts`) accept the label but do not consume it yet; `decode.worker.ts` posts its bytes when the load lists it in `rawSections`.

## Data Flow

### 1. Template Loading & Rendering

1. **Fetch**: `TemplateManager` fires the `<lynx-view>` `fetch` event (see "Fetch event" below), then the decode worker fetches the binary template bundle, or reads the body a listener gave `respondWith()`.
2. **Decode**: The bundle is sent to `decode.worker.js`, where it is parsed into `ElementTemplateSection`s.
3. **Render**: `LynxViewInstance` receives the decoded data.
4. **Assembly**: The Wasm core executes `leo_asm` opcodes to construct the actual DOM nodes via `createElementAPI`.

### 2. Event Handling

1. **User Action**: User interacts with a DOM element (e.g., click).
2. **Dispatch**: The event is captured by the main thread listener.
3. **Routing**:
   - If it's a **Worklet** event, it's processed on the Main Thread.
   - If it's a **BTS** (standard) event, it's sent via RPC to the Background Thread to trigger the React/JS handler.
4. **Coordinate normalization**: For events with positional payloads (`layoutchange`, `touch*`, `mouse*`, `click`/`tap`) and for the `boundingClientRect` UI method, the host `<lynx-view>`'s viewport top-left is subtracted from the emitted coordinate fields so consumers receive lynx-view-relative values, matching native Lynx semantics. The lynx-view's rect is cached by `BoundingClientRectService` (one per `LynxViewInstance`); the cache is invalidated at most once per `requestAnimationFrame`, so CSS `transform`s on the lynx-view (which `ResizeObserver` would miss) are eventually picked up without a per-event measurement and without amplifying event-modification feedback loops.

## Development & Build

This package uses a hybrid build system involving `pnpm`, `rsbuild`, and `cargo`.

### Scripts

- **`pnpm build`**: Runs `scripts/build.js`.
  1. Compiles Rust to Wasm (`wasm32-unknown-unknown`) using `cargo`.
  2. Generates high-performance JS bindings with `wasm-bindgen`.
  3. Optimizes the binary size with `wasm-opt`.
  4. Builds three variants: `client` (browser runtime), `server` (SSR), and `encode` (build tool).
- **`pnpm test`**: Runs `rstest`. Note: If you modify Rust code, you must run `pnpm build:wasm` first for the changes to take effect in the tests.

### Configuration

- **`rsbuild.config.ts`**: Configures the bundling of the client-side JavaScript, ensuring correct entry points (`ts/client/index.ts`) and output paths.
- **`rstest.config.ts`**: Configures the test runner, including mappings to load the Wasm binary during tests.

### Testing Strategy

- **`tests/element-apis.spec.ts`**: A key test file. It validates the `MainThreadWasmContext` logic by mocking the Wasm binding entirely in JavaScript (`WASMJSBinding.ts`). This allows testing DOM manipulation logic without loading the actual Wasm binary in every test.
- **`tests/encode.spec.ts`**: Verifies that the CSS encoder correctly serializes various CSS rules.
- **`tests/lazy-load.spec.ts`**: Ensures that custom elements are loaded dynamically only when needed.
- **Rust Tests**: run `cargo test --all-features` and `cargo test --target wasm32-unknown-unknown --all-features` separately.
- **Server E2E Tests (`packages/web-platform/web-core-e2e`)**:
  - Located in `packages/web-platform/web-core-e2e`.
  - Uses `rstest` to run server tests against the **built artifacts** (e.g., `dist/api-globalThis.web.bundle`).
  - Verifies server-side execution of templates using `executeTemplate` and isolated VM contexts.
  - Run with `pnpm test:server` inside the `web-core-e2e` directory. `pnpm test` is reserved for Playwright e2e tests.

## Guidelines for LLMs

1. **Context Matters**: Determine if you are working on **Core Logic** (Rust), **Binding Logic** (TypeScript), or **Application Logic** (BTS).
2. **Performance is Key**: This package is the engine. Avoid main-thread blocking concepts. Prefer Wasm for heavy compute.
3. **Testing**: When modifying `src/main_thread`, ALWAYS add corresponding tests in `tests/element-apis.spec.ts` to verify the JS-side behavior.
4. **Documentation**: Keep this file updated if you add new modules or change the architecture.

## Technical Learnings

### WASM <-> JS Interop

- **Recursive Borrowing**: Avoid patterns where Rust calls JS, and JS immediately calls back into Rust to retrieve data that Rust already possesses. This will cause `RefCell` borrowing panics ("recursive use of an object").
- **Object Passing**: Instead of passing IDs (like `uniqueId`) from Rust to JS and having JS callback to retrieve the object, pass the object reference (e.g., `&web_sys::HtmlElement`) directly from Rust to JS. `wasm-bindgen` handles this seamlessly and key for avoiding re-entrant calls.

### External Bundles (`lynx.fetchBundle` / `lynx.loadScript`)

External bundles let a card load extra `.web.bundle`s at runtime (used by `@lynx-js/externals-loading-webpack-plugin`). Web supports the **async** path only (there is no `promise.wait()`).

**Key idea: mts and bts chunks have different formats, so don't lump them into one custom/external section — route each to the bundle slot whose format it matches, exactly like the card does.** An external bundle's mts chunk rides `LepusCode`, its bts chunk rides `Manifest`, its CSS rides `StyleInfo`. The decode worker + runtime then reuse the card's own lepus/manifest paths.

- `lynx.fetchBundle(url)` → `Promise<{ url, code, errorMsg }>` (`code` `0` = ok, `-1` = fail, `-2` = timeout-not-supported). `LynxViewInstance.loadExternalBundle` decodes it through the same `TemplateManager` + decode worker as a lazy component (`queryComponent`), with override config `{ isLazy: 'false', isExternalBundle: 'true' }`. Its section handlers do the registration automatically: `Manifest` → `onBTSScriptsLoaded` → `updateBTSChunk(url, backgroundCode)` (bts worker `templateCache`); `LepusCode` → `onMTSScriptsLoaded` → `lepusCodeUrls.set(url, …)` (mts). The `urlMap['root']` guard skips the page render (an external bundle has no `root` chunk), and `startBTS()` is idempotent.
- `lynx.loadScript(sectionPath, { bundleName })` returns a section's exports:
  - **bts**: `nativeApp.loadScript(sectionPath, bundleName)` → `readScript` from `templateCache` (`/<sectionPath>`) → the bts chunk wrapper. **The plugin consumes the return value as the module's exports**, and lynx-core (>= 0.1.4) runs the `init`.
  - **mts**: `lepusCodeUrls.get(bundleName)[sectionPath]` → the decode-worker-built blob url → `mtsRealm.loadScriptSync` returns its `module.exports`.

**The two realms wire `lynx` differently — check both when touching either API:**

- **bts** (`createBackgroundLynx`): the worker's `lynx` is built by `@lynx-js/lynx-core` (web-core requires **>= 0.1.4**). lynx-core calls `getNativeLynx().loadScript` / `getNativeLynx().fetchBundle` — forwarded from `createBackgroundLynx`, so those methods **must** be defined there (removing `loadScript` makes `lynx.loadScript` `undefined` and the externals call throws — verified by the `external-bundle` e2e). In **>= 0.1.4** lynx-core's own `loadScript` wrapper runs `_$executeInit` (and caches) on the returned `{ init }` object, so `createBackgroundLynx.loadScript` returns `nativeApp.loadScript(...)` **without** calling `.init`. (Historical: 0.1.3 forwarded `lynx.loadScript = getNativeLynx().loadScript` verbatim with no init handling, so there the method had to call `.init` itself.)
- **mts** (`createMainThreadGlobalAPIs` / `createMainThreadLynx`): injected into the iframe realm; `loadScript` resolves the section's blob url from `lepusCodeUrls` and evals it via `mtsRealm.loadScriptSync`.

### Fetch event (`<lynx-view>` `fetch`)

`LynxFetchEvent` (`ts/client/mainthread/LynxFetchEvent.ts`) follows the service worker `FetchEvent`: `request` plus `respondWith()`, which must be called synchronously during the dispatch, at most once, and stops propagation. A rejected promise, a non-`Response`, a used body, or an `error`/`opaque`/`opaqueredirect` response is a network error (`TypeError`). No `respondWith()` means the original fetch runs unchanged. The event bubbles and is composed.

**The main thread only dispatches; the thread that needs the bytes reads them.** `transferResponse` posts the status, headers and body: the body `ReadableStream` itself where streams are transferable (`canTransferStreams()`), otherwise a `MessagePort` that `pumpStreamToPort` feeds with each chunk's `ArrayBuffer` transferred (chunks that do not own their whole buffer are copied first). `reviveResponse` (`ts/client/transferredResponse.ts`) rebuilds the `Response` in the worker.

- **Decode worker**: every template load starts on the main thread, so `TemplateManager.#load` fires the event _before_ posting `load` (no extra round trip when unanswered) and sends the response in `LoadTemplateMessage.response`. `fetchBundle` requires the view that loads the bundle (`fetchEventTarget`), so no load can skip the event. Bundles cached by the shared `templateManager` are reused without a new event, also across views.
- **Background thread**: `createFetchWithEvent` is the `fetch` of `loadScriptAsync`. For http(s) urls only (`toInterceptedUrl`; `blob:` chunk urls skip it, like a service worker) it calls `dispatchFetchEventEndpoint`, a transfer-returning RPC handled by `registerFetchEventHandler` on that view's own port, so shared workers (`lynx-group-id`) reach the right view.
- **Main thread script**: its `lynx.fetchBundle` and `__QueryComponent` go through `TemplateManager`, as do the background thread's `fetchBundle`/`queryComponent` RPCs.
- **Not intercepted**: synchronous loads (`readScript`/`loadScript` sync XHR in the background thread, `loadScriptSync`/`__LoadLepusChunk` in the main thread script realm), which cannot wait for an asynchronous `respondWith()`; ESM `import()` of `nativeModulesMap`/`napiModulesMap`; and web-core's own wasm and chunks, which load before any view exists.

### Web binary external bundle build

Built with `defineExternalBundleRslibConfig(userLibConfig, { target: 'web' })` from `@lynx-js/lynx-bundle-rslib-config` (default `target: 'tasm'` = native bundle via `@lynx-js/tasm`). For the **web** target, `webEncode.ts` routes each section by the `encoding` tag `ExternalBundleWebpackPlugin` sets from the chunk's layer — not by name, since a user-declared `layer: 'main-thread'` entry has no `__main-thread` suffix:

- `JsBytecode` (main-thread chunk) → `lepusCode` (the mts chunk).
- other JS → `manifest` (the bts chunk), keyed `/<sectionPath>` to match the card's `/app-service.js` convention.
- `CSS` → `StyleInfo` (the web style engine pre-processes it; never rebuild stylesheets in the browser).
- JS is kept as **raw source** (the `JsBytecode` tag only selects the slot) — do **not** add the lynx_core AMD wrapper at build time; the runtime wraps each chunk at load. Encoded via `@lynx-js/web-core/encode` (`SDRA`/`WROF` magic header).

### Decode worker chunk wrappers (mts format mismatch)

The external mts chunk is a webpack/rspack **library** that writes to bare `exports`. The bts chunk wrapper (`createBundleInitReturnObj`) passes `exports` as a parameter, so the bts chunk fits `Manifest` directly. But the `LepusCode` decode wrapper is `(function(){ const navigator=…; [module.exports=]CODE })()` — it provides the iframe `module` but **not** `exports`, and its lazy variant expects CODE to be an _expression_ (the shape lazy-component roots use). So the decode worker's `LepusCode` case has an **external variant** (gated on `config.isExternalBundle`) that prepends `var exports=(module.exports={});` to give the library chunk a CommonJS env. Don't try to make one wrapper serve both shapes — the lazy _expression_ form and the library _exports_ form are incompatible.

`lynx.fetchBundle` also loads the lazy bundles ReactLynx builds for `engineVersion` 3.9 and later, and their mts chunk has the _expression_ form: the section `main-thread` is an uncalled `(function (globDynamicComponentEntry) {…})`, or `(function () {})` when the bundle has no main-thread code. The runtime calls what `lynx.loadScript('main-thread', …)` returns, so within an external bundle this chunk gets the `module.exports=` prefix (`getLepusChunkPrefix`). It is recognized by the section name **and** the start of its text, because a library entry with an explicit main-thread layer may be named `main-thread` too. If `ReactWebpackPlugin` or `LynxTemplatePlugin` changes that text, change the worker with it.

### CSS hot updates

`@lynx-js/css-extract-webpack-plugin` emits `<name>.<hash>.css.hot-update.json`, whose `content` is a base64 web bundle (from `WebEncodePlugin`) holding **all** the CSS of the template. Its background-thread runtime dispatches `lynx.hmr.css`, and the main-thread runtime calls `lynx.getDevtool().replaceStyleSheetByIdWithBase64(cssId, content, entry)` for the changed css id and each dependency.

- `createMainThreadGlobalAPIs` → `LynxViewInstance.replaceStyleSheetWithBase64`, which skips a bundle identical to the last one for that entry (the runtime repeats the call per css id).
- `ts/client/mainthread/hotUpdateStyleSheet.ts` reads the bundle's `StyleInfo` section and decodes it with `decode_style_info`, using the entry's stored config and the view's `transform*` flags, as the decode worker does on load.
- `MainThreadWasmContext.replace_style_sheet` → `StyleManager.replace_style_sheet` removes the `<style>` elements recorded for that entry, pushes the new sheet, and, without `enableCSSSelector`, recomputes the CSS OG styles of the entry's elements (matched by `l-e-name`).
- `entry` is `'__Card__'`/`undefined` for the card or the lazy bundle url. The runtime reads it from `lynx.__chunk_entries__`, which the runtime wrapper of a native bundle fills. A web bundle has no runtime wrapper, so `createNativeApp`'s `setCard` gives the background `lynx` an empty map: the runtime works unchanged and sends every update without an entry. `createStyleSheetResourceFromBundle` therefore leaves out a bundle whose `isLazy` configuration differs from the entry's, so the update of a lazy bundle does not replace the card's style sheets; the styles of async chunks and lazy bundles are not hot-updated on web.

### Style-engine test gotcha

jsdom creates no `sheet` for a `<style>` inside a shadow root, so the CSS OG rules (`enableCSSSelector: false`) cannot be read in tests; spy on the binding's `getClassList`, which `update_css_og_style` calls for every element it recomputes.

When testing external/lazy stylesheets, assert **`background-color`**, not `color`: the web style transformer makes `color` cascade/inherit, so a `color` assertion can pass even when the stylesheet was never applied (false positive). `decode_style_info`'s `entryName` (set when `isLazy`) scopes selectors with `[l-e-name="<url>"]`; pass `isLazy: 'false'` to load an external bundle's CSS globally.

## Benchmarking

### Rust (wasm32)

- Run: cargo bench --target wasm32-unknown-unknown --all-features
- Bench entry: packages/web-platform/web-core/benches/wasm_bench.rs
- Bench helper module: packages/web-platform/web-core/benches/support/bench_support.rs

Notes:

- Keep helper modules under benches/support/ so Cargo does not treat them as standalone benchmark targets.
- The helper is included into the crate via a #[path = "../benches/support/bench_support.rs"] module in src/lib.rs, gated behind cfg(all(feature = "client", feature = "encode", target_arch = "wasm32")).

### Lynx XML resources

`xmlToTasmJSON` stores ordered resource declarations in the reserved `lynxXMLResources` page config when a card has external resources or repeated scripts. Inline scripts stay in the Lepus and manifest chunk maps. `ts/client/mainthread/runMarkupResources.ts` processes the declarations per view before rendering. Background scripts run via `runMarkupScriptEndpoint` after the entry manifest and Lynx Core are ready. With external styles, the decode worker compiles all styles together through the lazy markup encoder and returns the result over a per-view message port.
