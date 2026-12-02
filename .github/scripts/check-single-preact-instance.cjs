#!/usr/bin/env node

// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
const { readFileSync } = require('node:fs');

const { parseAllDocuments } = require('yaml');

// pnpm may store the package-manager lock and the workspace lock in separate YAML documents.
const lockfiles = parseAllDocuments(readFileSync('pnpm-lock.yaml', 'utf8')).map(
  document => {
    if (document.errors.length > 0) throw document.errors[0];
    return document.toJS();
  },
);
const vendor = '@lynx-js/internal-preact';
const workspace = lockfiles.find(lock => lock.catalogs?.lynxjs?.preact);
const catalog = workspace?.catalogs.lynxjs.preact;

let expected;
if (catalog?.specifier?.startsWith(`npm:${vendor}@`)) {
  expected = `${vendor}@${catalog.version}`;
} else if (
  catalog
  && workspace.packages?.[`preact@${catalog.version}`]?.resolution?.tarball
    === catalog.specifier
) {
  expected = `preact@${catalog.version}`;
} else {
  throw new Error(
    'The lynxjs catalog must resolve preact to the vendored registry package or the tarball it specifies.',
  );
}

for (const section of ['packages', 'snapshots']) {
  const entries = lockfiles.flatMap(lock => Object.keys(lock[section] ?? {}))
    .filter(key => key.startsWith('preact@') || key.startsWith(`${vendor}@`));
  // A snapshot may append its peer dependencies or patch hash to the package ID.
  if (
    entries.length !== 1
    || (entries[0] !== expected && !entries[0].startsWith(`${expected}(`))
  ) {
    throw new Error(
      `Expected only ${expected} in lockfile ${section}. Found ${
        entries.join(', ') || 'none'
      }.`,
    );
  }
}

console.info(`All preact specifiers resolve to ${expected}.`);
