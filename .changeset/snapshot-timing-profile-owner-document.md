---
"@lynx-js/react": patch
---

Scope Snapshot and Element Template timing pipelines and background profile diff tracking to each component's `ownerDocument` instead of the singleton page root. Legacy `setState` timing flags are ignored until Preact attaches the component to its parent container, including during construction and `componentWillMount`.
