---
"@lynx-js/web-core": patch
"@lynx-js/react": patch
"@lynx-js/lynx-bundle-rslib-config": patch
---

Fix runtime loading of Web external and lazy bundles:

- Resolve automatic asset paths from the bundle's fetch-time URL in both JavaScript realms, including relative URLs, nested output IDs, and cached or delayed execution.
- Add retryable Web `lynx.loadLazyBundle` and export React's loader through `@lynx-js/react/experimental/lazy/load`. Use producer metadata and explicit lazy requests to select the correct script wrappers, including empty main-thread chunks.
- Isolate cached decodes by bundle mode and CSS transforms. Preserve QueryComponent's URL-scoped styles and unscoped FetchBundle/external styles during loading and CSS hot updates.
- Report asynchronous chunk-loading failures once, release partial script resources, and allow retries after decode or registration failure.
- Register available sections without starting the host lifecycle for lazy or external bundles, including sections named `root` and bundles sharing the entry URL. Preserve Worker API receivers and immutable globals.
