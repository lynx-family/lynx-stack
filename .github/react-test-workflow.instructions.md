---
applyTo: ".github/workflows/test.yml"
---

Invoke the Snapshot and Element Template runtime test scripts separately and sequentially when forwarding CI flags. Appending flags to `pnpm run test:snapshot && pnpm run test:et` passes them only to Element Template; Snapshot silently retains its default timeout and reporters. Pass the same argument array to both scripts and to the React transform tests without changing coverage thresholds.
