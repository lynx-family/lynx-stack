---
"@lynx-js/skill-vanilla-lynx": patch
---

Upgrade `check-lynxml.ts` to validate multi-resource `.lynxml` documents via `parseLynxXMLResources`, check ordered synchronous `LynxRuntime` `<script src>` loading and duplicate/lexical `LynxRuntime` conflicts, merge multi-block inline scripts for shared lexical scope analysis, and emit thread-aware `LynxRuntime` migration hints.
