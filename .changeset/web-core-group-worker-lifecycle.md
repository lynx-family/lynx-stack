---
"@lynx-js/web-core": patch
---

Fix two problems with background workers shared through `lynx-group-id`. Removing a card no longer leaves its NAPI loader, and through it the card's state, in memory until the worker stops. Removing a card before it has started no longer stops the worker that other cards in the group still use.
