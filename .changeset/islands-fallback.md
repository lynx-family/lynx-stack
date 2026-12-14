---
"@lynx-js/islands": minor
---

Add the `fallback` and `onMetrics` props to the ReactLynx `Island` component.

Export `IslandFallback`, `IslandFallbackState`, and `IslandMetrics` from `@lynx-js/islands/react`. `fallback` renders placeholder or error UI while an island bundle is loading or has failed to load or mount, accepting a static `ReactNode` or a render function receiving `{ status: 'loading' }` or `{ status: 'error', error, retry }`. Calling `retry()` clears any cached download failure for the entry URL and retries loading and mounting the island, while background-only evaluation errors after a successful main-thread mount continue to report via `onError` without replacing mounted content.

`onMetrics` emits a single merged snapshot per mount with background bundle load duration (`loadDuration`, `cacheHit`), native Lynx `PipelineEntry` rendering/layout/paint timings (`pipeline`, matched via `__lynx_timing_flag` and `lynx.performance.createObserver` using a custom flag or defaulting to `instanceId`, flushing on early unmount after load), or `error` on load/mount failure.

When an island fails to mount on the first screen, hydration reports the failure once without repeating the same mount. Explicit retries and switching entries still start a new mount.
