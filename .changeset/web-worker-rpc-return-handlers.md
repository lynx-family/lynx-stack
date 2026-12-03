---
"@lynx-js/web-worker-rpc": patch
"@lynx-js/web-core": patch
---

Fix a memory leak in asynchronous calls between threads. Every call with a return value, such as a native module call, kept its return handler in memory after the reply arrived.
