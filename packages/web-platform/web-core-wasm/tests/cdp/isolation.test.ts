// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Where the inspector is in the production bundle `pnpm turbo build` leaves in
// `dist/client_prod/`: no file holds a part of the `./cdp` entry, and the half next
// to the engine is in a file of its own. That a view loads neither is in
// `web-core-e2e/tests/web-core-wasm/inspector.spec.ts`.

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { expect, test } from '@rstest/core';

const root = path.resolve(import.meta.dirname, '../..');

/** The text of each file with this extension in a directory of the package, by its name. */
const read = (directory: string, extension: string): Map<string, string> =>
  new Map(
    readdirSync(path.join(root, directory), {
      recursive: true,
      encoding: 'utf8',
    })
      .filter((file) => file.endsWith(extension))
      .map((file) => [
        path.basename(file),
        readFileSync(path.join(root, directory, file), 'utf8'),
      ]),
  );

const built = read('dist/client_prod', '.js');

const having = (files: Map<string, string>, text: string): string[] =>
  [...files].filter(([, content]) => content.includes(text))
    .map(([file]) => file);

test('no file of the bundle has the entry', () => {
  const entry = read('ts/cdp', '.ts');
  for (const text of ['data-lynx-cdp-overlay', 'getNodeForLocation']) {
    // The search finds what it looks for.
    expect(having(entry, text)).not.toEqual([]);
    expect(having(built, text)).toEqual([]);
  }
});

test('the half in the engine\'s Worker is one file of its own', () => {
  expect(having(built, 'SourceRange out of bounds'))
    .toEqual(['web-core-wasm-inspector.js']);
  // The file of the Worker is among those searched.
  expect(built.has('web-core-wasm-engine-worker.js')).toBe(true);
});
