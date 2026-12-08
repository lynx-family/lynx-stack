---
applyTo: "packages/web-platform/web-core/src/template/template_sections/style_info/**,packages/web-platform/web-core/tests/encode.spec.ts"
---

When decoding imported stylesheets, CSS ID 0 makes the selector global within its entry guard. Otherwise, combine the sorted importer IDs in one zero-specificity `:where()` guard. Mutate the selector list in place so generated `> *` rules reuse the same entry and CSS ID guards without retaining an unscoped copy. Cover child-rule generation with `linear-weight-sum`, and preserve the CSS OG class-to-declaration map for every importer.

After changing generated selectors, run both the web-core encode tests and the web-core-e2e server tests after the full Turbo build. The server snapshots include scoped stylesheet output from built bundles and must be updated alongside the decoder snapshots.
