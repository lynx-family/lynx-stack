---
"@lynx-js/qrcode-rsbuild-plugin": patch
---

Pause `process.stdin` and close the dev/preview server cleanly before exiting CLI shortcuts so child worker processes (e.g. `ts-checker-rspack-plugin`) are terminated before returning to the shell instead of clobbering terminal mode after exit.
