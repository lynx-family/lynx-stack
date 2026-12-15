---
"@lynx-js/skill-vanilla-lynx": patch
---

Validate the optional root `config` as JSON in `check-lynxml.mjs`. The performance guide now covers reusing nodes and images across updates, batching flushes, setting `flex-shrink: 0` on fixed-size flex items, and prioritizing work needed for the first screen.

Use the Rspeedy page entry and thread macros for Vanilla Lynx projects. The bundled examples now handle unused host updates.

The package is now maintained alongside GenUI in lynx-stack. The checker build now uses `acorn` `^8.19.2` and `eslint-scope` `^9.1.3`.
