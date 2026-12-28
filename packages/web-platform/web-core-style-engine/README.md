# web-core-style-engine

The style engine of the experimental web runtime. It is
[stylo](https://github.com/servo/stylo) 0.25.0, as published on crates.io, with
the patches in `patches/stylo`. `web-core-engine` connects stylo to a
document.

## How cargo finds the patched stylo

`[patch.crates-io]` in the root `Cargo.toml` replaces `stylo` with
`packages/web-platform/vendor/stylo`. Only the `Cargo.toml` and the `.gitignore` in
that directory are committed. The sources next to them are generated:

```sh
packages/web-platform/web-core-style-engine/scripts/prepare-stylo.sh
```

Run it once after a checkout and again after a change to a patch. It does
nothing when the sources are current. `--force` generates them again. The script
replaces the sources in place, so a build of the same checkout has to be
finished before the script generates them again.

- Commands that only read manifests (`cargo metadata`, `cargo fmt`) work without
  the generated sources. Commands that compile stylo do not.
- Do not edit the generated files: the next run that is not a no-op replaces
  them. A run that finds its stamp current does not look at them, so after an
  accidental edit use `--force`.
- The script stops with an error when the published files do not have the
  expected hash, when a patch does not apply, or when the patched `Cargo.toml`
  differs from the committed one.

## The patches

Each file starts with a text that says what it changes and why the runtime needs
it. The paths in a patch are relative to the root of the published crate. The
files are applied in the order of their names, and a later file may change lines
that an earlier one added.

Most changes are behind the cargo feature `lynx`, which patch 0001 adds. It
restricts the property table and the value grammar to what Lynx documents. The
workspace always enables it; a build without it is not tested.

`patches/stylo/0001-…` contains the whole of `properties/lynx_properties.txt`,
the list of enabled properties, also for properties that later patches add.

### Changing a patch

Make a repository in which each patch is one commit. The commit subject is the
file name:

```sh
patches="$(git rev-parse --show-toplevel)/packages/web-platform/web-core-style-engine/patches/stylo"
work="$(mktemp -d)"
cp -R "${CARGO_HOME:-$HOME/.cargo}"/registry/src/*/stylo-0.25.0/. "$work"
cd "$work"
git init -q && git config core.autocrlf false
git add -A -f && git commit -qm published && git tag published
for file in "$patches"/*.patch; do
  git apply "$file" && git add -A -f && git commit -qm "${file##*/}"
done
```

Change the commits (`git commit --fixup`, `git rebase -i --autosquash
published`), or add one with the name of a new patch as its subject. Then write
the files. A header is kept from the existing file; a new patch needs one written
by hand.

```sh
for commit in $(git rev-list --reverse published..HEAD); do
  name="$(git show -s --format=%s "$commit")"
  header="$(sed '/^diff --git /,$d' "$patches/$name" 2> /dev/null || true)"
  {
    printf '%s\n\n' "$header"
    git diff --abbrev=12 --no-renames --diff-algorithm=histogram "$commit^" "$commit"
  } > "$name.new"
  mv "$name.new" "$patches/$name"
done
```

Run `prepare-stylo.sh` and the tests afterwards. When a patch changes the
crate's `Cargo.toml`, copy `Cargo.toml` from the repository above to
`packages/web-platform/vendor/stylo/Cargo.toml` as well.

### Moving to another stylo version

1. Change `VERSION` in `scripts/prepare-stylo.sh`, and the versions of `stylo`,
   `stylo_dom`, `stylo_traits`, `selectors`, `servo_arc`, `cssparser`, `euclid`
   and `app_units` in the root `Cargo.toml`, to those that belong together.
   Renovate ignores these crates.
2. Rebase the commits of the repository above onto the new published files and
   write the patches.
3. Copy the patched `Cargo.toml` to
   `packages/web-platform/vendor/stylo/Cargo.toml`.
4. Run the script. It stops and prints the hash of the new files. Compare the
   crate with the release it claims to be, then put the hash into
   `SOURCE_SHA256`.

## Tests

```sh
cargo test -p web-core-style-engine
```

`tests/stylo` holds the integration tests of the patched stylo. They cover the
grammar, the computed values and the interpolation that the patches add. A new
test file is a module of `tests/stylo/main.rs`, not a test target of its own: the
release profile uses LTO, and every test target links stylo again.

## License

This crate is licensed under Apache-2.0. Stylo is licensed under the
[Mozilla Public License 2.0](https://www.mozilla.org/en-US/MPL/2.0/), and the
files the patches change or add stay under it. So does
`tests/stylo/support/test_element.rs`, as its header says. The source of a build is the
published crate, <https://crates.io/crates/stylo/0.25.0>, together with the patch
files in `patches/stylo`.
