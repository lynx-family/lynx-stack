---
"@lynx-js/genui": patch
"@lynx-js/lynx-xml": patch
---

Align `.lynxml` block ordering (`<style>` before `<script>`) in `compileLynxXMLPage` and style-preset assembly, prefer complete fenced artifacts in `extractLynxXmlArtifact`, mark `@lynx-js/genui-lynx-xml` side-effect-free for tree-shaking, and remove dangling colons left by stripped prompt code fences.
