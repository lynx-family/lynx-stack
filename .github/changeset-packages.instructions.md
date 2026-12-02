---
applyTo: ".changeset/*.md"
---

Changesets must target publishable packages. With `privatePackages.version: false`,
private workspace packages are ignored even when absent from the explicit `ignore`
list; do not combine them with publishable packages in one changeset. OpenUI code
under the private `@lynx-js/genui-openui` workspace is published through
`@lynx-js/genui`, so record its release changes against `@lynx-js/genui`.

When reverting an unreleased package change, remove its pending changeset.
If the revert needs no release, run `pnpm changeset add --empty` so the PR
passes `pnpm changeset status --since=origin/main` without scheduling a version bump.
