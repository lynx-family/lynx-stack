---
applyTo: "packages/web-platform/web-core/ts/client/{mainthread/TemplateManager.ts,background/background-apis/createChunkLoading.ts},packages/web-platform/web-core/tests/{template-manager,chunk-loading}.spec.ts"
---

Tie queued sections to their decode attempt's bundle object so an error cannot let stale work mutate a retry with the same cache key. Dispose unpublished script Blob URLs when discarding sections, including handlers skipped after an earlier rejection. Preserve the first error and allow retrying the URL.

Cold, concurrent, and cached registration must invoke handlers only for sections present in the decoded bundle.

The asynchronous chunk loader must call back once on fetch, HTTP, body-read, or compilation failure. Invoke application callbacks outside the read/compile rejection handler so their exceptions cannot trigger a second callback.

Capture the page-resolved absolute URL on `DecodedTemplate` before awaiting Worker readiness. Register it with the scripts and decode mode, preserving logical URLs for lookups and CSS scope. Both realms must retain that source across navigation, cache replay, and pending script loads. Register main-thread source metadata before executing the entry root. Re-registering a URL must replace its previous mode; cover synchronous and asynchronous loads.

Worker global proxies must return non-configurable, non-writable own function properties unchanged to satisfy JavaScript Proxy invariants.
