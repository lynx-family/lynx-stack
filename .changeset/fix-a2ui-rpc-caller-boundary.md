---
"@lynx-js/genui": patch
---

Enforce A2UI 1.0 agent caller boundaries and `requiresUserActivation` rules on nested `@call` arguments and `${...}` template calls inside `callRendererFunction`, returning `INVALID_FUNCTION_CALL` (with static argument preflight before sibling execution and depth-limit fail-closed handling), and guard against malformed `callRendererFunction` envelopes without throwing.
