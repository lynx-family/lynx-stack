---
applyTo: "{packages/react/transform/crates/swc_plugin_snapshot/**,packages/react/runtime/src/snapshot/**,packages/web-platform/web-core/ts/client/mainthread/**,examples/react-ssr-lynxml/**}"
---

When changing snapshot element numbering, keep the server JSX markers in sync with client create() order, including generated SlotV2 wrappers. Test nested snapshots with overlapping part IDs and verify DOM identity after hydration. Incompatible marker formats must fall back to BTS creation before binding updates or refs.

Emit the client snapshot ID verbatim in `data-lynx-snapshot` and number the descendants with `data-lynx-part` in the server JSX transform. Verify the same unannotated JSX still produces standard client snapshot registrations on JS, LEPUS and MIXED targets.
