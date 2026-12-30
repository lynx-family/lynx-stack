---
"@lynx-js/web-core": patch
---

Fix `lynx.getI18nResource()` being unavailable to background scripts on Web. It synchronously returns the current card's translation JSON or an empty string until a resource is ready. A cache miss preserves the last successful translation.
