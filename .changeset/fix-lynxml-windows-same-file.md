---
'@lynx-js/lynx-xml': patch
---

Fix `lynxml build` falsely rejecting distinct existing output files on Windows when `statSync` reports colliding or precision-truncated 64-bit NTFS/container file IDs. Use `BigInt` `statSync` for file identity checks, and on Windows disambiguate matching IDs via `realpathSync.native` and hard-link count (`nlink > 1n`).
