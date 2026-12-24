---
applyTo: "packages/lynx/element-template-polyfill/**"
---

Use the JSON definitions emitted by ReactLynx's Element Template transform. Verify the physical tree through Element PAPI and the logical slot tree through hydration serialization. Keep template handles opaque and restrict their children to other template instances, including when a main-thread ref exposes an underlying element.
