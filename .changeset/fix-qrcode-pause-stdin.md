---
"@lynx-js/qrcode-rsbuild-plugin": patch
"@lynx-js/rspeedy": patch
---

Close the dev/preview server before exiting Rspeedy CLI and pause `process.stdin` in `@lynx-js/qrcode-rsbuild-plugin` CLI shortcuts so child worker processes (e.g. `ts-checker-rspack-plugin`) are terminated before returning to the shell instead of clobbering terminal mode after exit.
