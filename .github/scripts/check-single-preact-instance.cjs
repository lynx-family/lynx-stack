#!/usr/bin/env node

// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
const { readFileSync } = require('node:fs');

const { parse } = require('yaml');

const { catalogs } = parse(readFileSync('pnpm-workspace.yaml', 'utf8'));
const spec = catalogs.lynxjs.preact;
const expected = spec.startsWith('npm:') ? spec.slice(4) : `preact@${spec}`;
const lockfile = readFileSync('pnpm-lock.yaml', 'utf8');
const keys = lockfile.matchAll(
  /^ {2}['"]?((?:preact|@lynx-js\/internal-preact)@[^\s'"]+)['"]?:(?=\s|$)/gm,
);
const instances = new Set(Array.from(keys, match => match[1]));

if (instances.size !== 1 || !instances.has(expected)) {
  throw new Error(
    `Expected only ${expected} in pnpm-lock.yaml. Found: ${
      [...instances].join(', ') || 'none'
    }.`,
  );
}

console.info(`All preact specifiers resolve to ${expected}.`);
