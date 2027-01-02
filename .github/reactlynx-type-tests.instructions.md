---
applyTo: "packages/react/type-tests/**"
---

Keep ReactLynx CSS consumer compatibility tests self-contained in `packages/react/type-tests` and executed by `rstest` without external repository checkouts in CI. Combine the static Lynx engine CSS specification (`src/engine-css.json`) with dynamic discovery of `keyof CSSProperties` so every declared and engine-defined property is covered.

Maintain both the expanded declaration snapshot (`css-declarations.snap`) and the real-world ReactLynx consumer usage snapshots (`css-usage.snap`, `css-scenarios.snap`). Always test unannotated style object variables and spreads alongside a known sibling property (`width: 100`) so newly added narrow optional properties cannot silently break existing consumer code. Record deterministic `ok` or sorted TypeScript diagnostic codes (`TSxxxx`) in snapshots rather than raw compiler message prose.
