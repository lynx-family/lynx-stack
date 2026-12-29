---
"@lynx-js/react": patch
---

Fix a memory leak where `runOnMainThread` kept the function and its captured values alive on the background thread after the call finished. Each queued invocation now has its own callback identity, even when the same function is called repeatedly before a commit.
