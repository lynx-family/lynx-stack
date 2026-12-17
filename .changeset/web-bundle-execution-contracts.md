---
"@lynx-js/web-core": patch
"@lynx-js/template-webpack-plugin": patch
---

Preserve the worker global and callback identities when external bundles execute. Compiled automatic public paths use the bundle's execution URL without replacing the application global.

Start streamed cards after their startup sections are ready, without waiting for the response to close. Keep completed bundles out of the cache until decoding finishes, reject startup failures immediately, and isolate late messages from failed attempts.
