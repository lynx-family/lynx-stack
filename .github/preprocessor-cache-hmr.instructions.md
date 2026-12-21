---
applyTo: "packages/rspeedy/plugin-react/test/preprocessor-cache.test.ts"
---

Keep the HMR test's original preprocessor counts and output assertions. Set a nonzero watcher aggregation window to coalesce filesystem events from each write, and defer the compile waiter with `setImmediate` so Rspack can re-arm its watcher before the next edit. Increasing the test deadline alone does not prevent duplicate rebuild notifications.
