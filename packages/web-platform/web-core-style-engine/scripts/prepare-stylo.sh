#!/usr/bin/env bash
#
# Writes the patched stylo sources next to the committed manifest in
# packages/web-platform/vendor/stylo, where the root Cargo.toml's
# [patch.crates-io] entry reads them.
#
#   prepare-stylo.sh           do nothing when the sources are current
#   prepare-stylo.sh --force   write them again
#
# Cargo downloads the published crate. The unpacked files must match
# SOURCE_SHA256, the patches in patches/stylo are applied in name order, and
# the patched Cargo.toml must equal the committed one, which is never written.

set -euo pipefail

VERSION="0.25.0"
# SHA-256 of the list "<sha256>  <path>" of the crate's files, sorted by path.
SOURCE_SHA256="b3fc94b273c128840de52e747451fc063a283d33a5c69d1054ac9f0b24e0b37c"
LOCK_TIMEOUT_SECONDS=600

die() {
  printf 'prepare-stylo: error: %s\n' "$*" >&2
  exit 1
}

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
crate_dir="$(dirname "$script_dir")"
root="$(cd "$crate_dir/../../.." && pwd -P)"
patches="$crate_dir/patches/stylo"
out="$root/packages/web-platform/vendor/stylo"
stamp="$out/.stamp"
lock="$out/.lock"
work="$out/.work.$$"

[ "$#" -eq 0 ] || { [ "$#" -eq 1 ] && [ "$1" = "--force" ]; } \
  || die "usage: prepare-stylo.sh [--force]"
[ -f "$out/Cargo.toml" ] || die "$out/Cargo.toml is missing; it is a committed file"

if command -v sha256sum > /dev/null; then
  sha256() { sha256sum "$@"; }
elif command -v shasum > /dev/null; then
  sha256() { shasum -a 256 "$@"; }
else
  die "neither sha256sum nor shasum is installed"
fi

patch_files=()
for file in "$patches"/*.patch; do
  [ -f "$file" ] || die "no patches in $patches"
  patch_files+=("${file##*/}")
done

# The version and the source hash are in this script, so its hash covers them.
inputs() {
  sha256 < "${BASH_SOURCE[0]}"
  sha256 < "$out/Cargo.toml"
  (cd "$patches" && sha256 "${patch_files[@]}")
}
wanted="$(inputs | sha256)"

is_current() {
  [ -f "$stamp" ] && [ "$(cat "$stamp")" = "$wanted" ]
}

if [ "$#" -eq 0 ] && is_current; then
  echo "prepare-stylo: packages/web-platform/vendor/stylo is current"
  exit 0
fi

# mkdir either creates the directory or fails, so one process holds the lock.
locked=""
cleanup() {
  rm -rf "$work"
  if [ -n "$locked" ]; then rm -rf "$lock"; fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

waited=0
until mkdir "$lock" 2> /dev/null; do
  owner="$(cat "$lock/pid" 2> /dev/null || true)"
  # A process releases the lock before it ends, so a lock that still names an
  # ended process was left behind.
  if [ -n "$owner" ] && ! kill -0 "$owner" 2> /dev/null \
    && [ "$(cat "$lock/pid" 2> /dev/null || true)" = "$owner" ]; then
    die "process $owner ended without releasing $lock; delete that directory and run again"
  fi
  [ "$waited" -lt "$LOCK_TIMEOUT_SECONDS" ] \
    || die "waited ${LOCK_TIMEOUT_SECONDS}s for $lock (process ${owner:-unknown}); if no such process runs, delete that directory"
  sleep 1
  waited=$((waited + 1))
done
locked=1
echo "$$" > "$lock/pid"

if [ "$#" -eq 0 ] && is_current; then
  echo "prepare-stylo: packages/web-platform/vendor/stylo is current"
  exit 0
fi

# Left by runs that were killed; the lock is ours, so no other run uses them.
rm -rf "$out"/.work.*
mkdir -p "$work/fetch" "$work/tree"

# A package of its own that depends on the published crate: the [patch] entry
# of the root manifest does not apply to it. Starting from the root lock file
# keeps the versions of stylo's dependencies the same.
cat > "$work/fetch/Cargo.toml" << MANIFEST
[package]
name = "fetch-stylo"
version = "0.0.0"
edition = "2021"

[lib]
path = "lib.rs"

[dependencies]
stylo = "=$VERSION"

[workspace]
MANIFEST
: > "$work/fetch/lib.rs"
if [ -f "$root/Cargo.lock" ]; then cp "$root/Cargo.lock" "$work/fetch/Cargo.lock"; fi

# Run from the root, so that its toolchain file and cargo configuration apply.
metadata="$(cd "$root" && cargo metadata --format-version 1 \
  --manifest-path "$work/fetch/Cargo.toml")" \
  || die "cargo could not download stylo $VERSION"
source_manifest="$(printf '%s' "$metadata" \
  | grep -oE "\"manifest_path\":\"[^\"]*[/\\\\]stylo-$VERSION[/\\\\]+Cargo\\.toml\"" \
  | sort -u | sed -e 's/^"manifest_path":"//' -e 's/"$//')" || true
[ -f "$source_manifest" ] \
  || die "cargo metadata does not name the unpacked stylo $VERSION (got '$source_manifest')"

cp -R "$(dirname "$source_manifest")/." "$work/tree"
chmod -R u+w "$work/tree"
# Written by cargo, not part of the crate.
rm -f "$work/tree/.cargo-ok" "$work/tree/.cargo-checksum.json"

source_sha256="$(cd "$work/tree" && find . -type f | LC_ALL=C sort \
  | while IFS= read -r file; do sha256 "$file"; done | sha256)"
source_sha256="${source_sha256%% *}"
[ "$source_sha256" = "$SOURCE_SHA256" ] \
  || die "the files of stylo $VERSION in $(dirname "$source_manifest") have hash $source_sha256, expected $SOURCE_SHA256; if that directory was edited, delete it and run again"

# Without the ceiling, git finds the repository around
# packages/web-platform/vendor/stylo, takes the paths in a patch as relative
# to its root and skips them without an error.
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_PREFIX
export GIT_CEILING_DIRECTORIES="$work"
for name in "${patch_files[@]}"; do
  (cd "$work/tree" && git -c core.autocrlf=false -c apply.ignoreWhitespace=no \
    apply --whitespace=nowarn "$patches/$name") \
    || die "$name does not apply to stylo $VERSION"
done

if ! cmp -s "$work/tree/Cargo.toml" "$out/Cargo.toml"; then
  diff -u "$out/Cargo.toml" "$work/tree/Cargo.toml" >&2 || true
  die "packages/web-platform/vendor/stylo/Cargo.toml differs from the patched manifest (diff above); correct the committed file or the patch"
fi

# Cargo reads neither file of a path dependency, and a second lock file would
# only be confusing.
rm -f "$work/tree/Cargo.toml" "$work/tree/Cargo.toml.orig" \
  "$work/tree/Cargo.lock" "$work/tree/.cargo_vcs_info.json"

# The stamp goes first and comes last: an interrupted run is never current.
rm -f "$stamp"
find "$out" -mindepth 1 -maxdepth 1 \
  ! -name Cargo.toml ! -name .gitignore ! -name .lock ! -name '.work.*' \
  -exec rm -rf {} +
# find reports a failed command only in the `{} +` form.
find "$work/tree" -mindepth 1 -maxdepth 1 -exec sh -c 'mv "$@" "$0"' "$out/" {} +
printf '%s\n' "$wanted" > "$work/stamp"
mv "$work/stamp" "$stamp"

echo "prepare-stylo: wrote stylo $VERSION with ${#patch_files[@]} patches to packages/web-platform/vendor/stylo"
