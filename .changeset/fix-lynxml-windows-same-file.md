---
'@lynx-js/lynx-xml': patch
---

Fix `lynxml build` falsely rejecting distinct existing output files on Windows when `statSync` reports colliding or precision-truncated 64-bit NTFS/container file IDs. Resolve canonical paths via `realpathSync.native` and use `BigInt` `statSync` (`nlink > 1n`) for hard-link detection.
