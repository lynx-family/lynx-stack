---
"@lynx-js/react": patch
---

Fix React 19 type declarations (`types/react.d.ts`, `useId`, and `@lynx-js/react/compat` default export / `useDeferredValue` JSDoc), remove the outdated TTI restriction in `directives.md`, and emit a compile diagnostic instead of panicking on unsupported namespaced attributes on built-in elements in `swc_plugin_snapshot`.
