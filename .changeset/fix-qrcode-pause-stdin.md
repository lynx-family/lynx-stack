---
"@lynx-js/qrcode-rsbuild-plugin": patch
---

Pause `process.stdin` when exiting the interactive CLI shortcuts loop so asynchronous shutdown hooks do not race with the parent shell's terminal queries.
