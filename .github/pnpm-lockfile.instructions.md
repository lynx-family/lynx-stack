---
applyTo: "{pnpm-lock.yaml,package.json}"
---

Use the pnpm version pinned in package.json when updating the lockfile. Check `corepack pnpm --version` and prefer `corepack pnpm` if the shell's pnpm points to a different version. A frozen install alone does not verify canonical peer snapshots: run `corepack pnpm dedupe --check --lockfile-only` and `corepack pnpm peers check --lockfile-only`, matching CI, before committing lockfile changes.

Keep the workspace `@types/node` major aligned with the Node runtime in `.nvmrc` and the root `@tsconfig/node24` target, and update all workspace ranges together. Ambient globals from a newer Node major can change API Extractor declaration names without a source API change; check the runtime/type alignment before updating API reports.
