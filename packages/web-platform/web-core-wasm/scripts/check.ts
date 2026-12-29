// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Runs every `check:*` script of the package, one after another, and fails
// when one fails. The list is read from `package.json`, so a new check is in
// it. Arguments (`--chrome <path>`) are given to each. A check's whole output
// is in `check-report/<name>.log`; that of a failed one is printed too.

import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const report = path.join(root, 'check-report');

const { scripts } = JSON.parse(
  readFileSync(path.join(root, 'package.json'), 'utf8'),
) as { scripts: Record<string, string> };
const names = Object.keys(scripts).filter((name) => name.startsWith('check:'));

rmSync(report, { recursive: true, force: true });
mkdirSync(report);

const failed: string[] = [];
for (const name of names) {
  const { status, signal, error, stdout, stderr } = spawnSync(
    'pnpm',
    ['run', name, ...process.argv.slice(2)],
    { cwd: root, encoding: 'utf8', maxBuffer: Infinity },
  );
  if (error !== undefined) throw error;
  const output = `${stdout}${stderr}`;
  writeFileSync(
    path.join(report, `${name.slice('check:'.length)}.log`),
    output,
  );
  if (status === 0) {
    console.log(stdout.trimEnd().split('\n').at(-1));
  } else {
    failed.push(name);
    console.error(
      `${name} failed (${signal ?? `exit code ${String(status)}`}):\n${output}`,
    );
  }
}

if (failed.length > 0) {
  console.error(
    `${String(failed.length)} of ${
      String(names.length)
    } check scripts failed: ${failed.join(', ')}`,
  );
  process.exitCode = 1;
} else console.log(`${String(names.length)} check scripts passed`);
