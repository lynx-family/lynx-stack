---
"@lynx-js/skill-vanilla-lynx": patch
"@lynx-js/genui": patch
---

Split standalone Element PAPI, element event, and Lynx style references out of `@lynx-js/skill-vanilla-lynx` and compose the `@lynx-js/genui/lynx-xml` system prompt directly from `@lynx-js/lynx-xml` and `@lynx-js/skill-vanilla-lynx` without semantic text rewriting:

- `@lynx-js/skill-vanilla-lynx`: Extract standalone `references/element-papi.md` and `references/element-events.md`, make `references/style.md` delivery-neutral, refocus `references/lynxml.md` on wiring Vanilla Lynx into `.lynxml` (deferring format rules to the `lynx-xml` skill), and update trigger and outcome evals.
- `@lynx-js/genui`: Compose the Lynx XML system prompt directly from `@lynx-js/lynx-xml/skill/references/{source-blocks,page}.md` and `@lynx-js/skill-vanilla-lynx/references/{element-papi,element-events,style}.md`, clarify optional root `config` guidance, and remove semantic string filtering/replacement from `vanilla-lynx-skill.ts`.
