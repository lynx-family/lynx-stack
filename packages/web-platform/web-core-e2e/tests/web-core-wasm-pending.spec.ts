// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Every entry of `web-core-wasm-pending.ts` names a test of the project
// `web-core-wasm`, so that one whose test was renamed or removed does not stay,
// and no test is listed twice, so that it has one reason.
// The titles are those of `playwright test --list`, which runs nothing.

import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

import { expect, test } from '@playwright/test';
import type { JSONReport, JSONReportSuite } from '@playwright/test/reporter';

import { PENDING_ENTRIES, pendingKey } from '../web-core-wasm-pending.js';

const keysOf = (
  { title, specs, suites = [] }: JSONReportSuite,
  above: string[] = [],
): string[] => {
  const titles = [...above, title];
  return [
    ...specs.map((spec) => pendingKey([...titles, spec.title])),
    ...suites.flatMap((suite) => keysOf(suite, titles)),
  ];
};

/** What the listing command said, for a run of it that did not end with exit code 0. */
const failureText = (
  { code, signal, stdout, stderr }: {
    code?: number | string | null;
    signal?: string | null;
    stdout?: string;
    stderr?: string;
  },
): string => {
  let said: string;
  try {
    const { errors } = JSON.parse(stdout ?? '') as JSONReport;
    said = `errors: ${JSON.stringify(errors, null, 2)}`;
  } catch {
    said = `stdout, which is no JSON: ${(stdout ?? '').slice(0, 2000)}`;
  }
  return [
    'the listing of the tests failed',
    `exit code: ${String(code)}`,
    `signal: ${String(signal)}`,
    `stderr: ${stderr ?? ''}`,
    said,
  ].join('\n');
};

test('no pending test is listed twice', () => {
  const keys = PENDING_ENTRIES.map(([key]) => key);
  expect(keys.filter((key, i) => keys.indexOf(key) !== i)).toEqual([]);
});

test('every pending test is a test of the project', async () => {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [
      path.join(
        import.meta.dirname,
        '../node_modules/@playwright/test/cli.js',
      ),
      'test',
      '--list',
      '--project=web-core-wasm',
      '--reporter=json',
    ],
    {
      cwd: path.join(import.meta.dirname, '..'),
      maxBuffer: Infinity,
    },
  ).catch((error: Parameters<typeof failureText>[0]) => {
    throw new Error(failureText(error), { cause: error });
  });
  const { suites } = JSON.parse(stdout) as JSONReport;
  const tests = new Set(suites.flatMap((suite) => keysOf(suite)));
  expect(tests.size).toBeGreaterThan(0);
  expect(
    PENDING_ENTRIES.map(([key]) => key).filter((key) => !tests.has(key)),
  ).toEqual([]);
});
