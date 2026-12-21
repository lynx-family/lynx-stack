---
applyTo: "packages/webpack/react-webpack-plugin/**/*"
---

Analyze all entry pairs and asynchronous boundaries before adding or rebuilding modules. Await each injection before starting the next so no graph read overlaps a pending Rspack write.

For a shared asynchronous boundary, keep its local main-thread definitions and only the inherited definitions available on every incoming path. Revisit its children when this set shrinks. A first-visit check can miss required definitions, while enumerating paths through cyclic dynamic imports can make builds stall.

Use real Rspack compilation to test the ordering of graph reads and write callbacks without relying on timing sleeps. Count pending writes as an ordering invariant, not proof of a native crash: Rspack may batch callbacks. Distinguish controlled timing reproductions, module-graph exceptions, native panics, and runner-initiated shutdown failures in investigation reports.

When replacing the runtime in definition-injection fixtures, keep a package specifier in generated imports and resolve it to the fixture through a bundler alias. Do not interpolate a platform-native absolute path into JavaScript source; Windows backslashes become string escapes and can turn the drive letter into an unsupported URL scheme.
