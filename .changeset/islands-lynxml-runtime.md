---
"@lynx-js/islands": minor
---

Add a runtime for embedding UI across Lynx DSLs and a ReactLynx host adapter with native view props and automatic resource loading. Pass the bundle URL and logical entry name together as `entry={{ url, name }}`. An already available resource renders with the host's first frame and starts background interactions on the same instance when ready.

Host adapters pass a native container handle to `mountIsland`. The runtime calls `render(context, props)` with the current page, its `pageId`, and that container. Producers can use `context.pageId` to create nodes and append them directly to `context.container`.

Host adapters can pass an `isActive` callback to `initializeIslandBackground` to skip evaluating a background entry after unmount or replacement. The ReactLynx adapter uses this check and shares bundle downloads with other consumers.

Expose cross-DSL host and producer guidance at `@lynx-js/islands/skill`, with a LynXML authoring reference.
