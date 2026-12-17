---
"@lynx-js/genui": patch
"@lynx-js/lynx-xml": patch
---

Align Lynx XML root attribute normalization (`config`, single quotes, ASCII whitespace) with `@lynx-js/lynx-xml/parser`, prefer valid complete artifacts during fenced extraction, and emit `<style>` before `<script>` in `compileLynxXMLPage`, `assembleLynxXmlArtifact`, and `applyLynxXmlStylePreset`.
