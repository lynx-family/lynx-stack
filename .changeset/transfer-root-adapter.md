---
'@lynx-js/react': patch
---

Restore the opt-in `@lynx-js/react/experimental/transfer` entry as an adapter over independent Snapshot roots. Native creation, props updates, reload and destruction use root-owned hydration and UI work, without disabling ordinary `root.render` or introducing commit acknowledgements.
