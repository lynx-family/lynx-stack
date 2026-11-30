---
applyTo: "packages/islands/**"
---

Keep the root package independent of any source language or host DSL. Host adapters own thread dispatch and expose their framework's natural way to mount an island. The ReactLynx adapter lives at `@lynx-js/islands/react` and forwards native view attributes to the mount container.

Keep the [Lynx Islands skill](../packages/islands/skills/lynx-islands/SKILL.md) aligned with the host and renderer contracts. Place source-format syntax and examples in the skill's DSL-specific references.

Load the logical background section (or its hashed name from `__sectionMap`) on the background thread. Load `<name>__main-thread` and adopt the optional `<name>:CSS` stylesheet on the main thread using the resolved bundle URL. Share module evaluation within a host and create independent rendering state for each mounted view.

Verify first-frame rendering with the background thread disabled, then hydrate the same tree and check native node identity. Keep background-dependent interactions in the renderer's readiness callback so the initial render can run from props alone.

When the React host changes an island's entry or logical name, keep its native view and replace its renderer. Test switches while a previous fetch is pending so a late result cannot mount a superseded renderer.
