---
"@lynx-js/qrcode-rsbuild-plugin": patch
"@lynx-js/rspeedy": patch
---

Close the dev/preview server before exiting Rspeedy CLI and pause `process.stdin` in `@lynx-js/qrcode-rsbuild-plugin` CLI shortcuts so compiler `watchClose` hooks run cleanly on shutdown.
