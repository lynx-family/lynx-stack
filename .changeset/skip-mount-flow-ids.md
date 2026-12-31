---
"@lynx-js/react": patch
---

Fix Snapshot profiling so that `setState` calls during `componentWillMount` no longer attach a stale flow ID to a later update or error boundary retry.
