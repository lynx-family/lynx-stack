# web-core-style-engine

The style engine of the experimental web runtime. It is
[stylo](https://github.com/servo/stylo) 0.25.0, as published on crates.io, with
the commits of the branch `web-core` of <https://github.com/PupilTong/stylo>.
`web-core-engine` connects stylo to a document.

## How cargo finds the patched stylo

`[patch.crates-io]` in the root `Cargo.toml` replaces `stylo` with that
repository at the commit that `rev` names. Cargo fetches it like any other
dependency; there is nothing to generate after a checkout. The other stylo crates
come from crates.io.

The first commit of the branch holds the files of the published crate unchanged,
and its message gives their hash. Each later commit is one change, and its
message says what it changes and why the runtime needs it.

## The `lynx` feature

Most changes are behind the cargo feature `lynx`. It restricts the property table
and the value grammar to what Lynx documents. The workspace always enables it; a
build without it is not tested.

`properties/lynx_properties.txt` in the stylo repository is the list of enabled
properties. `style::properties::LYNX_PROPERTY_LIST` is its text, which
`tests/stylo/lynx_supported_properties.rs` reads.

## Changing stylo

1. Check out the branch `web-core` of the stylo repository, add commits on top
   and push them.
2. Put the new commit hash into `rev` in the root `Cargo.toml`.
3. Run `cargo metadata --format-version 1 > /dev/null`, which updates
   `Cargo.lock`. Only the `source` line of the `stylo` entry is expected to
   change. Cargo may also choose another version for a dependency that the lock
   file already has in two versions, as it did for the `syn` of `cssparser-macros`
   when the source of stylo changed. Put such a change back; after that,
   `cargo metadata --locked --format-version 1 > /dev/null` must pass.
4. Commit both files together with the change that needs them.

Do not rewrite the branch. Earlier commits of this repository name commits of it
in `rev`, and those must stay reachable.

To try a change before it is pushed, point the patch at a local checkout, and do
not commit that:

```toml
[patch.crates-io]
stylo = { path = "<checkout>" }
```

## Moving to another stylo version

1. Change the versions of `stylo`, `stylo_dom`, `stylo_traits`, `selectors`,
   `servo_arc`, `cssparser`, `euclid` and `app_units` in the root `Cargo.toml` to
   those that belong together. Renovate ignores these crates.
2. Compare the published crate with the release it claims to be before using it.
3. Make a new branch in the stylo repository. Its first commit holds the new
   published files unchanged, with their hash in its message. Apply the commits
   again on top. Leave `web-core` as it is, because earlier commits of this
   repository name commits of it.
4. Put the last commit of the new branch into `rev`, as described above.

## Tests

```sh
cargo test -p web-core-style-engine
```

`tests/stylo` holds the integration tests of the patched stylo. They cover the
grammar, the computed values and the interpolation that the commits add. A new
test file is a module of `tests/stylo/main.rs`, not a test target of its own: the
release profile uses LTO, and every test target links stylo again.

## License

This crate is licensed under Apache-2.0. Stylo is licensed under the
[Mozilla Public License 2.0](https://www.mozilla.org/en-US/MPL/2.0/). The only
stylo source in this repository is `tests/stylo/support/test_element.rs`, which
stays under that license, as its header says. The changed stylo sources are in
<https://github.com/PupilTong/stylo>, under the Mozilla Public License 2.0, and
the source of a build is the commit that `rev` names.
