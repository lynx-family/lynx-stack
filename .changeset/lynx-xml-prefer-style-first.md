---
'@lynx-js/lynx-xml': patch
'@lynx-js/genui': patch
---

Recommend and emit `<style>` before `<page>` and `<script>` sections in Lynx XML documents so engines can start parsing CSS in parallel while reading the rest of the document:

- `@lynx-js/lynx-xml`: Update `skills/lynx-xml/references/format.md` and the styled/dual-thread examples to put `<style>` first, and emit `<style>` before `<script>` in `compileLynxXMLPage`.
- `@lynx-js/genui`: Guide models to place `<style>` before `<page>` in `buildLynxXmlSystemPrompt`, and inject generated style-preset `<style>` blocks right after `<lynx ...>` when a document has no `<style>` section.
