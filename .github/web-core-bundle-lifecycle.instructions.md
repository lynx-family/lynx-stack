---
applyTo: "packages/web-platform/web-core/ts/client/{mainthread/TemplateManager.ts,background/background-apis/createChunkLoading.ts},packages/web-platform/web-core/tests/{template-manager,chunk-loading}.spec.ts"
---

Tie queued decode sections to the decoded bundle object for that attempt. A worker error can reject a load before its view becomes ready; its queued sections must not mutate a retry that reuses the same cache key. Dispose unpublished script Blob URLs when discarding these sections.

If a section handler rejects, dispose the script Blob URLs of every later queued section even though its handler is skipped. Those URLs already exist in the Worker but have not entered the bundle maps, so bundle cleanup alone cannot release them. Preserve the first registration error and allow a fresh attempt to load the same URL.

Keep cold, concurrent, and cached bundle registration consistent. Only invoke stylesheet, main-thread, and background-thread handlers for sections present in the decoded bundle.

The asynchronous background chunk loader must invoke its callback once on fetch, response-body, HTTP, or JavaScript compilation failure. Keep callback invocation outside the read/compile rejection handler so an application callback exception does not cause a second callback.

Register a bundle's scripts, decode mode, and page-resolved absolute execution URL together while preserving its logical key. Relative URLs must resolve against the page that fetched the bundle, not the Worker script's directory. Re-registering the same logical URL in lazy mode must clear its previous external-container mode; test both synchronous and asynchronous section loading across mode changes.

Capture that absolute URL on `DecodedTemplate` before awaiting Worker readiness. Both main-thread and background scripts must reuse it after page navigation or cached replay. Keep logical URLs for bundle lookups and CSS scope, and register main-thread source metadata before executing the entry root so nested chunk loads can read it.

When proxying the Worker global for automatic public paths, preserve immutable own function properties verbatim. Returning a function wrapper for a non-configurable, non-writable property violates JavaScript Proxy invariants.
