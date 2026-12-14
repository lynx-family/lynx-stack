---
"@lynx-js/genui": patch
---

Enforce A2UI 1.0 agent caller boundaries and `requiresUserActivation` rules on nested `@call` arguments and `${...}` template calls inside `callRendererFunction`, returning `INVALID_FUNCTION_CALL` (with static argument preflight before sibling execution, stopping template evaluation on the first error, and depth-limit fail-closed handling), guard against malformed `callRendererFunction` envelopes, and inherit the enclosing function's catalog ID when resolving unqualified nested calls through `FunctionCallContext`.
