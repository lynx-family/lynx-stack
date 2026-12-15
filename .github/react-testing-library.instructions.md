---
applyTo: "packages/react/testing-library/**"
---

When using `@lynx-js/react-signals` in ReactLynx testing-library tests, read `.value` in JSX so signal changes rerender through the ReactLynx snapshot pipeline. Do not pass a Signal object directly as a JSX child: that optimization mutates a browser text node directly and does not update the Lynx element tree.

Consume Signals through `@lynx-js/react-signals`; do not add direct `@preact/signals`, `@preact/signals-core`, or `preact` dependencies. The adapter package owns the compatible implementation and peer resolution.

When changing React runtime error messages, search test sources and snapshots across packages and update testing-library consumers as well as runtime tests. The ctx-not-found listener snapshot in `src/__tests__/lynx.test.jsx` exercises the hydration path and includes its operation, commit ID, and hydration flag. Testing-library imports generated runtime and plugin artifacts, so run the full repository build before validating the `react/testing-library` project.

Testing runtime init aliases must be applied after runtime alias plugins, including the internal `lynx:react` wrapper that embeds the alias plugin. Declare that ordering on the testing plugin with `pre`; keep production plugins independent of testing-library. The exported Rstest config resolves to `dist/rstest-config.js`, so rebuild it before validating source changes through consumer tests.

Import React types explicitly from `@lynx-js/react` in bundled declarations; do not rely on the ambient `React` namespace, which API Extractor's TypeScript 6 compiler cannot follow during declaration rollup.

Keep the named type imports in `types/entry.d.ts`: replacing them with `import type * as React` can make API Extractor traverse the runtime's Preact compatibility exports and fail to analyze `Children`. Validate declaration bundling before treating an equivalent TypeScript import rewrite as unnecessary.

Background function execution IDs remain increasing across runtime resets. In testing-library worklet transport snapshots, normalize numeric `_execId` values rather than assuming each test starts at 1 or recording IDs that depend on test order; retain the actual invocation and return-value assertions. Validate the complete `react/testing-library` project when changing runtime reset behavior, as it consumes built runtime artifacts.

A test-only multi-root host must remove its root's Portal content from external hosts on unmount, not just clear its own container. When relying on background removal patches, commit the unmount before retiring the document's patch buffer; hosts with main-thread resource ownership can release those resources directly. Keep an explicit external-host cleanup assertion.

When delaying messages from an already mocked native host, wrap and restore its dispatch function directly instead of spying on it again. Rstest can reuse the same mock for a second spy, making the captured original dispatch recurse into the new wrapper. Run public createRoot transport tests under both Vitest and Rstest.
