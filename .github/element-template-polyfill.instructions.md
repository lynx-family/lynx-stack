---
applyTo: "packages/lynx/element-template-polyfill/**"
---

Use the JSON definitions emitted by ReactLynx's Element Template transform. Verify the physical tree through Element PAPI and the logical slot tree through hydration serialization. Keep template handles opaque and restrict their children to other template instances, including when a main-thread ref exposes an underlying element.

Pass an array to `__SetCSSId` even for one element. The testing environment also accepts single elements, while Web Core requires arrays. Resolve list cell requests against the order submitted in the last flush because Web can defer those requests to a microtask.

Preserve the shape of the child slots passed to Element Template creation during hydration. Follow Native's InitializeChildSlots and SerializeChildSlots when distinguishing sparse entries, explicit empty groups, and slots nested under static elements. Keep any slot wrappers used for ReactLynx fixture snapshots in the test serializer.
