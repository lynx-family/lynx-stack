---
"@lynx-js/react": patch
---

Remove the legacy `TransferRegistry` compatibility export from `@lynx-js/react/internal` and its old controller protocol. Transfer hosts use the explicit `@lynx-js/react/experimental/transfer` entry rather than the core runtime's internal ABI.
