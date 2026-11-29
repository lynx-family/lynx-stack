---
applyTo: "packages/islands/**"
---

Keep the root package independent of any source language or host DSL. Host adapters own thread dispatch and expose their framework's natural way to mount an island. The ReactLynx adapter lives at `@lynx-js/islands/react` and forwards native view attributes to the mount container.

Load the logical background section (or its hashed name from `__sectionMap`) on the background thread. Load `<name>__main-thread` and adopt the optional `<name>:CSS` stylesheet on the main thread using the resolved bundle URL. Share module evaluation within a host and create independent rendering state for each mounted view.
