---
"@lynx-js/react": minor
---

Support React 18 and React 19 type definitions in ReactLynx. This release also updates the directives documentation and improves Snapshot diagnostics for namespaced attributes.

- Remove 14 legacy `@types/react` type re-exports dropped in React 19 (`CFactory`, `ChildContextProvider`, `ClassicFactory`, `ComponentFactory`, `ComponentSpec`, `Factory`, `FunctionComponentFactory`, `Mixin`, `ReducerAction`, `ReducerStateWithoutAction`, `SFCFactory`, `SVGFactory`, `VFC`, `VoidFunctionComponent`) from `types/react.d.ts`. Consumers on `@types/react@18` who imported these deprecated aliases from `@lynx-js/react` should import them directly from `react` or migrate to the non-deprecated replacements.
- Narrow the `@lynx-js/react/compat` default export type to match the actual runtime object (removing non-default named exports such as `root` from the default type) and align the `useDeferredValue` JSDoc with Preact's current synchronous identity behavior.
- Remove the outdated TTI restriction on main-thread functions from `packages/react/docs/directives.md`.
- Emit a compile-time span diagnostic instead of panicking on unsupported namespaced attributes on built-in elements in `swc_plugin_snapshot`.
