---
"@lynx-js/react": patch
---

Bind background `ownerDocument` per instance and consolidate remaining page-scoped background state (`removals`, `portalInserts`, `commitTasks`, and Element Template `hydrated`) onto `BackgroundSnapshotRoot` and `BackgroundElementTemplateRoot`.
