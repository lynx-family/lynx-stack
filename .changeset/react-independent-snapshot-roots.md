---
"@lynx-js/react": minor
---

Scope background patches, hydration, teardown, ref queues, flush options and profiling flow IDs to their owning document in both Snapshot and Element Template. Only the page root starts page timing pipelines.

Support independent Snapshot roots with document-owned hydration, patches, refs, events and worklet lifetimes. A hydrated root can insert and update native nodes while another root waits for its first screen. Reload and destruction retire only the affected root's pending work and native resources, including portals and detached nodes.

Restore `TransferRegistry` through the opt-in `@lynx-js/react/experimental/transfer` entry. The Transfer adapter now reuses independent Snapshot roots and can coexist with ordinary `root.render`. Props updates preserve component state; reload remounts only the requested instance. Transfer supports Snapshot main-page bundles, and ordered ref operations require Lynx SDK 2.16 or later.

**Transfer host migration:** Replace the old `__TransferFirstFrame`, `__TransferCommit`, `__TransferCommitResult` and `__TransferDisposed` cross-thread protocol with `__TransferSyncFirstScreen` and `__TransferUpdateMainThread`. Update both thread bundles and any custom bridge together. The snapshot payload remains opaque; per-commit sequences and acknowledgements are no longer required. Native create, props-update, reload and destroy command names remain unchanged.

Preserve expired detached Snapshot subtrees for later Suspense reattachment, without losing siblings or leaving duplicate native content.
