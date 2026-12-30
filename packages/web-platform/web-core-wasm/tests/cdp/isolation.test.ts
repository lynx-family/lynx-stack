// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Where the inspector is in the files `pnpm turbo build` leaves in `dist/`: no file
// of the runtime names the `./cdp` entry or holds a part of it, and its half next
// to the engine is in a file of its own. That a view loads neither is in
// `web-core-e2e/tests/web-core-wasm/inspector.spec.ts`.

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { expect, test } from '@rstest/core';

const dist = path.resolve(import.meta.dirname, '../../dist');

const read = (file: string): string =>
  readFileSync(path.join(dist, file), 'utf8');

/** Whether a file imports the entry or has a text only the entry has. */
const holdsEntry = (file: string): boolean => {
  const text = read(file);
  return /\b(?:from|import)\s*\(?\s*['"][^'"]*\/cdp\//.test(text)
    || text.includes('data-lynx-cdp-overlay')
    || text.includes('getNodeForLocation');
};

/** The built files other than the entry's own. */
const others = readdirSync(dist, { recursive: true, encoding: 'utf8' })
  .filter((file) => file.endsWith('.js') && !file.startsWith(`cdp${path.sep}`));

test('no other built file has the entry', () => {
  // The search finds what it looks for, and it looks at the whole runtime.
  expect(holdsEntry('cdp/index.js')).toBe(true);
  expect(others.length).toBeGreaterThan(20);
  expect(others.filter(holdsEntry)).toEqual([]);
});

test('the half in the engine\'s Worker is one file of its own', () => {
  expect(
    others.filter((file) => read(file).includes('SourceRange out of bounds')),
  ).toEqual([path.join('engine-worker', 'inspector.js')]);
});
