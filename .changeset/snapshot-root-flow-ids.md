---
"@lynx-js/react": patch
---

Keep profiling flow IDs with the Snapshot root that triggered an update. Rendering another root during that update no longer attaches the IDs to the wrong patch.
