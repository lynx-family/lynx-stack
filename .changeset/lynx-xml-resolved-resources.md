---
"@lynx-js/lynx-xml": minor
---

Add optional `resolvedResources` (`ReadonlyMap<string, string>`) to `compileLynxXMLPage` so callers can merge pre-resolved external `<script src>` and `<style src>` blocks in declaration order without adding I/O to `@lynx-js/lynx-xml/transform`, escape `<` as `\u003c` in lowered `<page>` JS string literals to prevent Native `</script >` truncation, and reject async scripts, hashbang scripts, unsafe closing sequences, and external CSS `@import` / relative `url()` / `image-set()` references when merging.
