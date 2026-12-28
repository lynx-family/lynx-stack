// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Writes `dist/`: the page's modules and their declarations (`tsc`), the
// engine's module and glue that `build:wasm` left in `binary/engine/`, and the
// programs `build-programs.ts` bundles.

import { execFileSync } from 'node:child_process';
import { cpSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const crate = fileURLToPath(new URL('..', import.meta.url));
// On Windows `pnpm` is a script, which only a shell runs.
const shell = process.platform === 'win32';
const run = (command: string, args: string[]): void => {
  execFileSync(command, args, { cwd: crate, stdio: 'inherit', shell });
};

rmSync(`${crate}dist`, { recursive: true, force: true });
run('pnpm', [
  'exec',
  'tsc',
  '-b',
  'ts/tsconfig.json',
  'ts/engine-realm/tsconfig.json',
  'ts/engine-worker/tsconfig.json',
  'ts/warm-up/tsconfig.json',
  'ts/background/tsconfig.json',
  'ts/decode-worker/tsconfig.json',
  'ts/cdp/tsconfig.json',
]);
cpSync(`${crate}binary/engine`, `${crate}dist/engine`, { recursive: true });
run('node', ['scripts/build-programs.ts']);
