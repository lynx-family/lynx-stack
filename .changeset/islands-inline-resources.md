---
"@lynx-js/islands": minor
"@lynx-js/rsbuild-plugin": patch
---

Support inline Island entries compiled into the current host or external Rslib bundle. Configure LynXML
resources through `pluginIslands({ inline })` and reference them by ID, without
importing XML as JavaScript or fetching a separate bundle. Preserve first-frame
rendering, background readiness and independent instance lifecycles. External
entries retain their exports and include the inline resources' styles. Registries
stay local to each bundled Island runtime so independent bundles can reuse names.
