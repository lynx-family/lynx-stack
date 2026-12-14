---
"@lynx-js/react": minor
---

**BREAKING CHANGE:** Remove the `@lynx-js/react/internal/document` entry point. Custom host integrations must create Snapshot and ElementTemplate nodes through the parent container's `ownerDocument` instead of the global document adapter.

Upgrade the bundled Preact fork from `@lynx-js/internal-preact@11.0.0-rc.1-20261117064723-40db422` to `@lynx-js/internal-preact@11.0.0-rc.1-20261204064228-0223bd3` with ownerDocument-based host node creation ([changes](https://github.com/lynx-family/internal-preact/compare/40db422...0223bd3)).

Scope background patches, hydration, teardown, ref queues, flush options and profiling flow IDs to their owning document in both Snapshot and Element Template. Only the page root starts page timing pipelines.

Add `createRoot()` to mount independent Snapshot trees directly on the page, without prerequisite containers or a default `root.render` call. Page roots retain their creation order even when rendered in a different order or initially empty. Create paired roots in the same order on both threads: main-thread render provides the first screen as soon as the native page and its initial data are ready, without waiting for background startup; each background root can render and hydrate later independently. `createRoot(selector)` also supports existing empty native page containers, paired by the same selector rather than creation order. Each root has its own `render` and `unmount`. Hydration, patches, refs, events and worklet lifetimes belong to the root's document. A hydrated root can insert and update native nodes while another root waits for its first screen. Unmount retires only the affected root's pending work and native resources, including portals and detached nodes; it removes owned page positions but preserves selector containers. Page reload retires all independent roots. The default `root.render` remains supported. Independent roots support Snapshot bundles, not Element Template or SSR.

Use `TransferRegistry` from the opt-in `@lynx-js/react/experimental/transfer` entry, not `@lynx-js/react/internal`. The Transfer adapter now reuses independent Snapshot roots and can coexist with ordinary `root.render`. Props updates preserve component state; reload remounts only the requested instance. Transfer supports Snapshot main-page bundles, and ordered ref operations require Lynx SDK 2.16 or later.

**Transfer host migration:** Replace the old `__TransferFirstFrame`, `__TransferCommit`, `__TransferCommitResult` and `__TransferDisposed` cross-thread protocol with `__TransferSyncFirstScreen` and `__TransferUpdateMainThread`. Update both thread bundles and any custom bridge together. The snapshot payload remains opaque; per-commit sequences and acknowledgements are no longer required. Native create, props-update, reload and destroy command names remain unchanged.

Initialize the main-thread Snapshot document lazily so unused main-thread rendering code can be removed from background bundles. Preserve expired detached Snapshot subtrees for later Suspense reattachment, without losing siblings or leaving duplicate native content.
