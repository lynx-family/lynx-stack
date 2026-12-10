---
"@lynx-js/debug-metadata-rsbuild-plugin": patch
---

Fix dev middleware returning `404 not_found` for `?field=bytecode-debug-info` in multi-environment builds (such as `web` + `lynx`) where child compilers share `outputPath` and `outputFileSystem`.
