---
"@lynx-js/react": minor
---

**BREAKING CHANGE:** Remove the `@lynx-js/react/internal/document` entry point. Custom host integrations must create Snapshot and ElementTemplate nodes through the parent container's `ownerDocument` instead of the global document adapter.

Upgrade the bundled Preact fork from `@lynx-js/internal-preact@11.0.0-rc.1-20261117064723-40db422` to the `bfd5201` preview with ownerDocument-based host node creation ([changes](https://github.com/lynx-family/internal-preact/compare/40db422...bfd5201)). This preview must be replaced with the corresponding npm release before publishing.

Initialize the main-thread Snapshot document lazily so unused main-thread rendering code can be removed from background bundles.
