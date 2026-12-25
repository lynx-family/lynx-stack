---
applyTo: "packages/lynx/element-template-polyfill/**"
---

Use the JSON definitions emitted by ReactLynx's Element Template transform. Verify the physical tree through Element PAPI and the logical slot tree through hydration serialization. Keep template handles opaque and restrict their children to other template instances, including when a main-thread ref exposes an underlying element.

Pass an array to `__SetCSSId` even for one element. The testing environment also accepts single elements, while Web Core requires arrays. Resolve list cell requests against the order submitted in the last flush because Web can defer those requests to a microtask.

Use the existing ReactLynx fixture outputs as the compatibility baseline. Check hydration commands and the resulting element tree separately. Headless SDK versions can expose different slot names and empty values, so record the runtime version when comparing traces.
