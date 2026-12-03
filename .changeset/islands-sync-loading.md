---
"@lynx-js/islands": minor
---

Add optional `entry.mode: 'sync' | 'async'` to `Island`, with asynchronous loading as the default. Synchronous mode waits up to five seconds for a Native bundle so the renderer can participate in the host's first frame. Requests and their results remain shared across modes; a timeout or a host without `wait()` continues loading asynchronously.

Host adapters can pass the same mode to `requestIslandBundle(url, mode)`. Background entry initialization and `onBackgroundReady` remain separate from bundle availability.
