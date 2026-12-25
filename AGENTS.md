# Lynx Stack

Check for package-specific `AGENTS.md` files along the path to the files you edit.
Run the commands below from the repository root.

## Build and Development

Use the Node.js version in `.nvmrc`, the pnpm version in `package.json` and the
Rust toolchain and targets in `rust-toolchain.toml`.

- Run `pnpm install --frozen-lockfile` on a fresh checkout or when dependencies
  or generated toolchain state may be stale.
- Run `pnpm turbo build` before tests, snapshot updates or use of generated
  binaries and end-to-end fixtures. Packages consume each other's build outputs.
  Package-local builds can leave those outputs inconsistent.
- For diagnosis, narrow the build with `pnpm turbo build --filter <package>`.
  Use the full build for validation. After editing ReactLynx transform Rust
  sources, rebuild the Wasm output before running compiled fixtures.

## Testing and Validation

Choose tests by the package's scripts and runner configuration.

- Run Vitest with `pnpm test --run`. Add `--project <name>` to select a
  project from `vitest.config.ts`.
- Run Rstest with `pnpm exec rstest run -c rstest.config.ts`.
  CI runs A2UI, OpenUI and Islands separately.
- Run type tests with `pnpm -r run test:type`.

See [test.yml](.github/workflows/test.yml) for the separate suites and Playwright
jobs, and [rust.yml](.github/workflows/rust.yml) for Rust fixtures and tests.

Before committing, run `pnpm dprint fmt` on changed files, including `Cargo.toml`
for workspace member and dependency ordering. CI also runs `pnpm biome check`
and `pnpm eslint . --flag v10_config_lookup_from_file`.

## Public API and Changesets

Document each public export and option in TSDoc. Include a one-sentence summary,
`@defaultValue` for defaults and `@example` where useful. Use `@packageDocumentation`
for package introductions and `typedoc.json` for entry points beyond `src/index.ts`.

Run both commands when changing public exports, types, options, defaults or TSDoc.

```sh
pnpm turbo build --filter @lynx-js/lynx-stack-docs
pnpm turbo api-extractor -- --local
```

Translate new strings in `docs/i18n/zh.json`. Commit changes to that file and
`packages/**/etc/*.api.md` reports. Leave generated API pages untracked.
See [docs/README.md](docs/README.md) for the generation and translation workflow.

For changes that require a release, run `pnpm changeset` and commit the resulting
file in `.changeset/`. Check with `pnpm changeset status --since=origin/main`.

## Commit Conventions

Omit `Co-Authored-By:` and other AI attribution footers from commit messages.
