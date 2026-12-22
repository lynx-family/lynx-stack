---
"@lynx-js/web-core": patch
---

Guard `publishEvent` RPC dispatch against calling `lynx-core`'s default Card-mode `publishEvent` (or its bound fallback) when `tt.appInstance` is nullish, preventing `TypeError` crashes on early or post-destroy UI events in ReactLynx Web cards.
