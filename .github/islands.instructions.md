---
applyTo: "packages/islands/**"
---

Keep the root package independent of any source language or host DSL. Host adapters own thread dispatch and expose their framework's natural way to mount an island. The ReactLynx adapter lives at `@lynx-js/islands/react` and forwards native view attributes to the mount container.

Keep React container ownership and lifecycle logic in `useIslandRenderer.ts`. Create one `IslandContainer` lazily inside the main-thread ref callback and retain it in `useMainThreadRef`. Mark its factory with `'main thread'`; keep renderer state, ref bindings, cleanup leases, helpers, and registry symbols inside that factory so the Hook only calls `attach` and no mutable container state crosses threads. Handle ref and renderer errors with explicit `try/catch` at each operation rather than a generic callback wrapper. Use a shared import where the adapter calls the ordinary cross-DSL runtime. Access Element PAPI through `globalThis` inside worklets so the compiler does not capture native functions from the background thread. Call Element PAPI globals directly in the ordinary runtime in `main.ts`.

Keep the [Lynx Islands skill](../packages/islands/skills/lynx-islands/SKILL.md) aligned with the host and renderer contracts. Place source-format syntax and examples in the skill's DSL-specific references. Explain Island mounting as embedding UI inside another host's container; present ReactLynx as one host example and link other DSLs to the shared host integration contract.

Keep `references/build.md` applicable to producers from any Lynx DSL. Lead with the compiled Island contract; source syntax and build tooling belong to each producer. Present `pluginIslands()` and `registerIsland()` as optional helpers, and preserve support for producers that export `create` directly.

For CommonJS exports and consumer-only build imports in reference code blocks, use adjacent Markdown ESLint directives scoped to `import/no-commonjs` or `import/no-unresolved`. Keep the documented source syntax and avoid adding package dependencies solely to resolve documentation examples.

Present LynXML as Island authoring with optional direct native preview support. Keep `references/lynxml.md` focused on renderer definitions and background interactions. Put preview-specific knowledge in `references/lynxml-direct-preview.md`, and route to each reference only when needed. The preview reference explains how to reuse the Island renderer through a document-local `mountAsPage` adapter based on the main-thread capabilities of `@lynx-js/lynx-runtime`, including lifecycle bindings, flushing and inlining the installed `iife/mts` script. Do not introduce an independent Page mode or a separate page renderer.

Load the logical background section (or its hashed name from `__sectionMap`) on the background thread. Load `<name>__main-thread` and adopt the optional `<name>:CSS` stylesheet on the main thread using the resolved bundle URL. Share module evaluation within a host and create independent rendering state for each mounted view.

Verify first-frame rendering with the background thread disabled, then hydrate the same tree and check native node identity. Keep background-dependent interactions in the renderer's readiness callback so the initial render can run from props alone. `entry.mode` defaults to `async`; only explicit `sync` mode calls Native `wait(5)` for a pending bundle. Reuse the pending request when an async consumer is followed by a sync consumer, and avoid repeated blocking after a timeout. Keep the asynchronous completion subscribed so a timeout or unsupported wait cannot poison the eventual result. `onBackgroundReady` means the background entry has executed. Producers with asynchronous setup must queue dependent requests or signal readiness separately.

Select the Island loading policy through `entry.mode`, preserving the resource URL unchanged. Do not infer the mode from query parameters or require a host-specific `sync` query in examples.

Keep the Island producer contract distinct from ordinary external modules and ReactLynx dynamic components. A bundle URL is compatible only when its module implements the Island contract; the Island loader does not prepare ReactLynx snapshots or establish the dynamic-component loader's context for nested imports.

When the React host changes `entry.url` or `entry.name`, keep its native view and replace its renderer. Test switches while a previous fetch is pending so a late result cannot mount a superseded renderer.

Call `requestIslandBundle(url)` directly on every React render so an available bundle can render immediately. Track background initialization by both URL and logical entry name. Report a pending failure to the latest error callback, and avoid reporting it again when the callback changes. Let shared downloads finish and check that the consumer still needs its entry before evaluating the background script. Keep loading, section mapping, and evaluation caching inside the runtime.

Keep pending bundle requests and evaluated sections in module-level maps, following ReactLynx's fetchBundle cache. Production module instances already isolate each host; do not key caches by the `lynx` object to accommodate test globals. Reset the module registry and re-import the runtime when a unit test simulates a new host. Dual-thread component tests must load separate bundle module instances for the main and background threads. Verify the native synchronous cache-hit callback and Web Promise rejection, reuse of cached download errors on rerender, and stylesheet behavior. Test ref replacement on the same native view independently of background readiness.

Pass the native container handle to `mountIsland` and read the current page on every mount. The React adapter gets the handle from the main-thread ref and uses the native element ID to find the previous renderer on reload. Keep the handles on the main thread and pass them to `render(context, props)` through `IslandRenderContext`. Cover missing page or container cleanup, first-frame hydration, and reused-view identity.

Use `@lynx-js/type-element-api` for main-thread Element PAPI globals such as `__LoadStyleSheet` and `__AdoptStyleSheet`. Include it in `tsconfig.build.json`'s `types` array so main-thread source uses the published stylesheet handle type without local declarations.

Keep LynXML registration in the optional Islands build plugin. Apply it to main-thread external bundle entry modules and expose each factory as the module’s existing `create` export. The generic LynXML loader owns script and CSS extraction.

Scope the `__ISLAND__` build flag to Rslib environments using `pluginIslands()`. Both thread scripts and their bundled dependencies share this flag.

For native Island preview, keep one renderer factory and call a document-local `mountAsPage` only from the fallback branch of the `__ISLAND__` check. Keep the inlined runtime, page creation, lifecycle subscriptions and other preview side effects inside that function. Exercise the raw document and check that preview-only code is absent from optimized Island sections.

Place the LynXML background interaction example after the basic renderer and before the link to build and host integration instructions. Give each renderer a separate reply event and correlate replies with a request revision so multiple instances and overlapping updates remain independent. For direct preview, register the main-thread ready listener before probing; the background script must register its business listener before announcing readiness and answering probes. Wait for both rendering and background readiness, call the renderer's readiness hook once with current props, and keep the preview handshake inside the non-Island branches on both threads.

Use short event names in Island examples and append the instance's element ID to reply event names. Add namespaces or protocol versions only when the integration needs them.

Pass an explicit empty object for payload-free preview handshake messages, including Runtime `sendMessage` calls. Native ContextProxy dispatch requires `data`; make the test bridge reject missing or undefined payloads so VM tests catch this native binding error.

Describe direct native preview using the project's existing development server to expose the raw `.lynxml` URL, without requiring a particular HTTP server tool. When opening a React Island host on Android, verify that both the host URL and the resource URLs compiled into it are reachable through ADB reverse; a reused server can listen on a different port from the embedded resource URLs.
