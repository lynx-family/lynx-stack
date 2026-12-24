---
applyTo: "{packages/lynx-xml/serializer/**,packages/react/runtime/src/server/**}"
---

Keep XML document assembly, attribute escaping, and resource serialization in `@lynx-js/lynx-xml/serializer`. Pass rendered page children verbatim to avoid encoding entities twice. ReactLynx owns component rendering, request data, and the optional SSR data script. Check both the parser round trip and sync/async SSR parity when changing this boundary.
