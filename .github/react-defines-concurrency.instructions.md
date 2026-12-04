---
applyTo: "packages/webpack/react-webpack-plugin/**/*"
---

Keep definition injection for entry pairs sequential: each pair reads the module graph and then adds or rebuilds modules, so starting another pair before those writes finish can access a graph that Rspack is still building. Include asynchronous boundary traversal in the same sequential operation.

Use real Rspack compilation to test the ordering of graph reads and write callbacks without relying on timing sleeps. Count pending writes as an ordering invariant, not proof of a native crash: Rspack may batch callbacks. Distinguish controlled timing reproductions, module-graph exceptions, native panics, and runner-initiated shutdown failures in investigation reports.

When replacing the runtime in definition-injection fixtures, keep a package specifier in generated imports and resolve it to the fixture through a bundler alias. Do not interpolate a platform-native absolute path into JavaScript source; Windows backslashes become string escapes and can turn the drive letter into an unsupported URL scheme.
