---
"@lynx-js/islands": minor
---

Add the `fallback` prop to the ReactLynx `Island` component to render placeholder or error UI while an island bundle is loading or has failed to load or mount.

Export `IslandFallback` and `IslandFallbackState` from `@lynx-js/islands/react`. `fallback` accepts a static `ReactNode` or a render function receiving `{ status: 'loading' }` or `{ status: 'error', error, retry }`. Calling `retry()` clears any cached download failure for the entry URL and retries loading and mounting the island, while background-only evaluation errors after a successful main-thread mount continue to report via `onError` without replacing mounted content.
