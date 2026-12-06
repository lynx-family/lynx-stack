---
applyTo: "**/package.json,pnpm-workspace.yaml"
---

Use the default `typescript` catalog and a package-local `tsc` for TypeScript 7 builds and checks. Keep tools that call the legacy JavaScript compiler API, such as TypeDoc and Typia's transformer, on TypeScript 6. The root build uses the native compiler for project references, then emits the three Typia projects with the patched compiler so the workspace CLI gets executable validators.
