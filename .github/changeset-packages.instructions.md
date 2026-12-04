---
applyTo: ".changeset/*.md"
---

Changesets must target publishable packages. With `privatePackages.version: false`,
private workspace packages are ignored even when absent from the explicit `ignore`
list; do not combine them with publishable packages in one changeset. OpenUI code
under the private `@lynx-js/genui-openui` workspace is published through
`@lynx-js/genui`, so record its release changes against `@lynx-js/genui`.

For an unreleased revert, remove the entries for fully reverted changes from
the pending changeset. Keep entries for packages that still need a release,
and delete the file when no entries remain.
If the revert needs no release, run `pnpm changeset add --empty` so the PR
passes `pnpm changeset status --since=origin/main` without scheduling a version bump.

When a stack is intended to ship in one release, review the final combined changesets rather than publishing one note per implementation step. Consolidate overlapping unreleased notes and describe the final API, not an intermediate removal followed by restoration. Record removed published entrypoints as breaking changes with the appropriate bump, mention bundled dependency upgrades once, and check the full release plan plus dependent peer ranges. Keep any unpublished preview dependency explicit until it is replaced by a publishable version.
