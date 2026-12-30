---
applyTo: "packages/webpack/**/*.{ts,js},packages/rspeedy/plugin-react/**/*.ts"
---

When changing ReactLynx code splitting, check both initial entries and modules shared by lazy pages. The native common chunk loader targets Lynx 3.6 independently of the React lazy bundle loader. A lazy page can reach the main thread through `processEvalResult` without executing its main-thread `import()`. Install that page's shared factories before evaluating its modules. Keep CSS in the consuming templates.

Register custom Rspack runtime requirements during `runtimeRequirementInTree`. Track affected chunks across passes when generating runtime modules. The native bridge only preserves built-in requirements across hook phases.
