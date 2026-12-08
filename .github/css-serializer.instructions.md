---
applyTo: 'packages/tools/css-serializer/**'
---

Nested CSS `var()` fallbacks are valid serializer input. Preserve their expressions in `defaultValueMap` so downstream consumers can resolve them at runtime. Regression tests must check parser errors as well as serialized declarations; checking only `root` can miss a diagnostic that blocks conversion.
