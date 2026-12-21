---
"@lynx-js/skill-vanilla-lynx": patch
"@lynx-js/genui": patch
"@lynx-js/lynx-runtime": patch
---

Document host callback reentrancy rules and next-frame flush coalescing across Vanilla Lynx, Lynx Runtime, and GenUI Lynx XML guidance:

- `@lynx-js/skill-vanilla-lynx`: Forbid synchronous tree-membership mutations and synchronous flushes inside main-thread scroll, animation, and transition callbacks across `SKILL.md` and `references/{element-events,main-thread,event,lynxml}.md`, add next-frame coalescing and `requestAnimationFrame` deferral patterns (including `0`-based rAF ID checks and teardown cancellation), and add a corresponding outcome eval.
- `@lynx-js/genui`: Propagate the shared `element-events.md` callback-reentrancy contract and document `LynxRuntime.requestNextFlush()` for optionless callback-driven UI flushes in the Lynx XML system prompt.
- `@lynx-js/lynx-runtime`: Clarify flush routing by update origin (`flushElementTree(options)` vs. `requestNextFlush()`) and synchronous scroll/animation callback non-reentrancy in `skills/lynx-runtime/SKILL.md`.
