// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Builds the engine's WebAssembly module and its wasm-bindgen glue into
// `binary/engine/`, where the engine's Worker names them
// (`ts/engine-worker/instance.ts`).
//
// The product runs on pages that are not cross-origin isolated: no shared
// memory, no wasm threads. `RUSTFLAGS` replaces every `rustflags` of a cargo
// configuration and holds the target features alone, all of which Chrome 135
// has and stable Rust accepts. The build has a target directory of its own,
// apart from cargo invocations with other flags.
//
// The wasm-bindgen CLI is the one `web-core` uses, a dotslash file of the
// version the workspace pins the `wasm-bindgen` crate to, followed by Binaryen
// `wasm-opt -O3 --strip-debug` from `web-core`.
//
// The script fails when the generated declarations differ from
// `ts/engine/web_core_wasm.d.ts`, the copy the programs are type-checked
// against, so the TypeScript build needs no wasm build and still cannot drift
// from the module.

import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const crate = fileURLToPath(new URL('..', import.meta.url));
const workspace = path.resolve(crate, '../../..');
const targetDir = path.join(workspace, 'target/web-core-wasm');
const outDir = path.join(crate, 'binary/engine');
const outName = 'web_core_wasm';

const targetFeatures =
  '+bulk-memory,+mutable-globals,+nontrapping-fptoint,+sign-ext,+simd128,+reference-types';
// 512 KiB shadow stack instead of rustc's 1 MiB default saves 512 KiB (8 pages)
// of initial WebAssembly linear memory while leaving ample headroom for 100+
// levels of nested flex/grid layout and CSS selector recursion.
const stackSize = '-C link-arg=-zstack-size=524288';

rmSync(outDir, { recursive: true, force: true });
execFileSync('cargo', [
  'build',
  '--release',
  '--locked',
  '--lib',
  '--target',
  'wasm32-unknown-unknown',
], {
  cwd: crate,
  env: {
    ...process.env,
    RUSTFLAGS: `-C target-feature=${targetFeatures} ${stackSize}`,
    CARGO_TARGET_DIR: targetDir,
  },
  stdio: 'inherit',
});
execFileSync(
  'pnpm',
  [
    'exec',
    'dotslash',
    '../web-core/scripts/wasm-bindgen',
    '--target',
    'web',
    '--out-dir',
    outDir,
    '--out-name',
    outName,
    path.join(targetDir, 'wasm32-unknown-unknown/release', `${outName}.wasm`),
  ],
  { cwd: crate, stdio: 'inherit', shell: process.platform === 'win32' },
);
const wasmOut = path.join(outDir, `${outName}_bg.wasm`);
const wasmOpt = path.resolve(
  crate,
  '../web-core/node_modules/.bin/wasm-opt',
);
execFileSync(
  wasmOpt,
  [
    '-O3',
    '--strip-debug',
    '--enable-bulk-memory-opt',
    '--enable-sign-ext',
    '--enable-simd',
    '--enable-reference-types',
    '--enable-nontrapping-float-to-int',
    '--enable-mutable-globals',
    wasmOut,
    '-o',
    wasmOut,
  ],
  { cwd: crate, stdio: 'inherit', shell: process.platform === 'win32' },
);

const declarations = `${outName}.d.ts`;
const checkedIn = path.join(crate, 'ts/engine', declarations);
if (
  readFileSync(path.join(outDir, declarations), 'utf8')
    !== readFileSync(checkedIn, 'utf8')
) {
  throw new Error(
    `binary/engine/${declarations} differs from ${
      path.relative(crate, checkedIn)
    }: copy the generated file over it`,
  );
}

console.log(path.relative(crate, path.join(outDir, `${outName}_bg.wasm`)));
