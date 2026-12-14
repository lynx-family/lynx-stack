---
"@lynx-js/genui": patch
---

Align A2UI 1.0 lifecycle error codes with the official conformance specification: report `CATALOG_NOT_FOUND` for unregistered `createSurface.catalogId`, report `INTEGRITY_ERROR` for duplicate `createSurface` IDs and updates/deletes targeting non-existent surfaces, and report `INTEGRITY_ERROR` when a single `updateComponents` or inline `createSurface.components` batch contains duplicate component IDs while still applying the deduplicated batch (last-write-wins).
