---
"@lynx-js/web-core": patch
"@lynx-js/react": patch
"@lynx-js/lynx-bundle-rslib-config": patch
---

Preserve each fetched bundle's source while executing decoded background and main-thread scripts so `output.publicPath: 'auto'` resolves assets relative to the bundle instead of Web Core's worker or blob URL. External bundles retain their exact URL, while component chunks receive a virtual child URL that preserves Rspeedy's lazy-bundle directory correction. Add retryable FetchBundle-based `lynx.loadLazyBundle` support in either realm, expose that loader through `@lynx-js/react/experimental/lazy/load` for startup integrations, keep lazy and external load state independent, and treat empty lazy main-thread chunks as no-ops instead of invalid `module.exports=` scripts. Mark React lazy-bundle requests explicitly so Web Core preserves their callable main-thread wrappers instead of decoding them as external containers.

External bundle builds now encode `isExternalBundle` and `isLazy` in bundle config, so Web Core can prefer producer metadata over FetchBundle caller fallbacks when choosing external-container vs lazy-component decode mode.

Keep cached and concurrent bundle loads consistent with their available sections, report asynchronous chunk-loading failures to callers, and discard queued work from failed decodes before a retry can reuse the same key. Preserve immutable Worker global functions and native method receivers. Isolate decoded CSS by all host transform flags and explicit bundle mode, retaining the first page overrides within each variant. CSS hot updates use the view's own decoded metadata and preserve QueryComponent, FetchBundle, and external-bundle scoping. External sections named `root` remain on-demand modules rather than starting the host page.

Preserve automatic asset URLs for Web external bundles with nested output IDs. Background execution retains the page-resolved source URL for relative bundle requests, and replacing a registered bundle also replaces its decode mode. Asynchronous script loads retain the source metadata selected when the load started.

Release queued script Blob URLs when an earlier configuration or stylesheet registration fails, preserve the original failure, and allow the bundle to retry. Register lazy and external variants of the entry URL without starting the card's background lifecycle.
