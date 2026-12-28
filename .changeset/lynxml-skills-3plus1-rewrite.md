---
"@lynx-js/lynx-xml": patch
"@lynx-js/lynx-runtime": patch
"@lynx-js/skill-vanilla-lynx": patch
"@lynx-js/islands": patch
"@lynx-js/genui": patch
---

Align the 3+1 Lynx XML skills (`lynx-xml`, `lynx-runtime`, `vanilla-lynx`, and `lynx-islands`) around strictly one-way layering and a single modern `<page>` + `LynxRuntime` authoring model:

- `@lynx-js/lynx-xml`: Unify container and multi-resource (`<script src>`, `<style src>`, `<base>`, `async`) documentation into `references/format.md` and `references/build.md`, remove redundant `source-blocks.md` and `compatibility.md`, and remove upward references to Island or runtime skills.
- `@lynx-js/lynx-runtime`: Focus `skills/lynx-runtime/SKILL.md` on public MTS/BTS/`scope` APIs, `<script src>` / ESM loading, messaging handshakes, flush routing, and scope-based unit testing without exposing raw host lifecycle internals.
- `@lynx-js/skill-vanilla-lynx`: Standardize interactive `.lynxml` authoring on declarative `<page>`, `LynxRuntime`, `__GetPageElement()`, and Element PAPI; retire raw host lifecycle references (`main-thread.md`, `event.md`, `background.md`); remove the GenUI-only 72-property CSS ban list from `references/style.md`; merge external-bundle guides into `references/external-bundles.md`; and update `check-lynxml.ts` to validate multi-resource documents and shared-scope scripts via `parseLynxXMLResources`.
- `@lynx-js/islands`: Standardize `.lynxml` Island producers on `<page>` + version-pinned `LynxRuntime` `<script src>` and move custom `create()` / `context.emit` renderers to JS/TS modules.
- `@lynx-js/genui`: Move GenUI's single-block XML rules and strict CSS allowlist/forbidden lists into `packages/genui/lynx-xml/src/genui-policy.ts` while continuing to import neutral `<page>`, Element PAPI, and Element Event references.
