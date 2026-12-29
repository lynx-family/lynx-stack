// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Builds the engine's WebAssembly module and its wasm-bindgen glue into
// `binary/engine/`. The package's `build` copies them to `dist/engine/`,
// where `build-programs.ts` reads the glue.
//
// The product runs on pages that are not cross-origin isolated: no shared
// memory, no wasm threads. `RUSTFLAGS` replaces every `rustflags` of a cargo
// configuration and holds the target features alone, all of which Chrome 135
// has and stable Rust accepts. The build has a target directory of its own,
// apart from cargo invocations with other flags.
//
// The wasm-bindgen CLI is the one `web-core` uses, a dotslash file of the
// version the workspace pins the `wasm-bindgen` crate to. Binaryen does not
// run: the module is checked here unoptimized.
//
// After the build the script reads the module back and fails unless it
// imports no memory and declares no shared memory: `WebAssembly.Module`'s
// import list for the first, the limits flags of the memory section for the
// second. It also fails when the generated declarations differ from
// `ts/engine/web_core_wasm.d.ts`, the copy the programs are type-checked
// against, so `pnpm test:type` needs no wasm build and still cannot drift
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

function leb(bytes: Uint8Array, at: number): [value: number, next: number] {
  let value = 0;
  let shift = 0;
  let index = at;
  for (;;) {
    const byte = bytes[index];
    if (byte === undefined) throw new Error('truncated LEB128 in the module');
    index += 1;
    value += (byte & 0x7f) * 2 ** shift;
    if ((byte & 0x80) === 0) return [value, index];
    shift += 7;
  }
}

/** The limits flags of every memory the module's memory section declares. */
function declaredMemoryFlags(bytes: Uint8Array): number[] {
  const flags: number[] = [];
  let at = 8;
  while (at < bytes.length) {
    const id = bytes[at];
    const [size, body] = leb(bytes, at + 1);
    if (id === 5) {
      let [count, cursor] = leb(bytes, body);
      for (; count > 0; count -= 1) {
        const flag = bytes[cursor] ?? 0;
        flags.push(flag);
        let next: number;
        [, next] = leb(bytes, cursor + 1);
        if ((flag & 1) !== 0) [, next] = leb(bytes, next);
        cursor = next;
      }
    }
    at = body + size;
  }
  return flags;
}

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
    RUSTFLAGS: `-C target-feature=${targetFeatures}`,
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

const wasmPath = path.join(outDir, `${outName}_bg.wasm`);
const bytes = readFileSync(wasmPath);
const module = new WebAssembly.Module(bytes);
const memoryImports = WebAssembly.Module.imports(module).filter((entry) =>
  entry.kind === 'memory'
);
if (memoryImports.length > 0) {
  throw new Error(
    `the module imports memory: ${JSON.stringify(memoryImports)}`,
  );
}
const flags = declaredMemoryFlags(bytes);
if (flags.length !== 1) {
  throw new Error(
    `expected one declared memory, found ${String(flags.length)}`,
  );
}
if (flags.some((flag) => (flag & 2) !== 0)) {
  throw new Error('the module declares a shared memory');
}
console.log(
  `${path.relative(crate, wasmPath)}: ${
    String(bytes.length)
  } bytes, one unshared memory, no memory import`,
);
