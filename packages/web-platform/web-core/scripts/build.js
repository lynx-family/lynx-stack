// run command and dump output
import { execSync } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.join(__dirname, '..');
const cargoOutput = path.join(
  '..',
  '..',
  '..',
  'target',
  'wasm32-unknown-unknown',
  'release',
  'web_core.wasm',
);
const cargoOutputDebug = path.join(
  '..',
  '..',
  '..',
  'target',
  'wasm32-unknown-unknown',
  'debug',
  'web_core.wasm',
);
// build the standard wasm package

function build(
  featureName,
  rustFlags,
  wasmBindgenArgs,
  optimizeArgs,
  wasmTarget = 'web',
  overrideOutDir = undefined,
) {
  const outDir = path.join(
    packageRoot,
    'binary',
    overrideOutDir ?? featureName,
  );
  const outputWasmName = `${featureName}`;
  const outputWasmDebugName = `${featureName}_debug`;
  const outputWasm = path.join(outDir, outputWasmName);
  const outputWasmDebug = path.join(outDir, outputWasmDebugName);
  // build release
  execSync(
    `cargo build --release --target wasm32-unknown-unknown  --features ${featureName}`,
    {
      cwd: packageRoot,
      stdio: 'inherit',
      env: { ...process.env, RUSTFLAGS: rustFlags },
      shell: true,
    },
  );
  execSync(
    `pnpm exec dotslash ./scripts/wasm-bindgen ${wasmBindgenArgs} --out-dir ${outDir} --target ${wasmTarget} --out-name ${outputWasmName} ${cargoOutput}`,
    { cwd: packageRoot, stdio: 'inherit' },
  );
  execSync(
    `pnpm wasm-opt --enable-bulk-memory  ${optimizeArgs} ${outputWasm}_bg.wasm -o ${outputWasm}_bg.wasm`,
    { cwd: packageRoot, stdio: 'inherit' },
  );
  // build debug
  execSync(
    `cargo build --target wasm32-unknown-unknown  --features ${featureName}`,
    {
      cwd: packageRoot,
      stdio: 'inherit',
      env: { ...process.env, RUSTFLAGS: rustFlags },
      shell: true,
    },
  );
  execSync(
    `pnpm exec dotslash ./scripts/wasm-bindgen ${wasmBindgenArgs} --keep-debug --out-dir ${outDir} --target ${wasmTarget} --out-name ${outputWasmDebugName} ${cargoOutputDebug}`,
    { cwd: packageRoot, stdio: 'inherit' },
  );
}
/**
 * https://webassembly.org/features/
 * https://doc.rust-lang.org/reference/attributes/codegen.html#wasm32-or-wasm64
 * https://doc.rust-lang.org/rustc/platform-support/wasm32-unknown-unknown.html
 * feature    |   chrome | firefox |  safari
 * bulk-memory|   75     |  79     |   15
 * sign-ext   |   74     |  62     |   14.1
 * simd       |   91     |  89     |   16.4
 * ref-types  |   96     |  79     |   15
 * multivalue |   85     |  78     |   13.1
 * nontrapping-float-to-int | 75 | 64 | 15
 * mutable-globals | 74 | 61 | 13.1
 */

/**
 * The shadow stack of the Rust code, at the bottom of linear memory.
 *
 * rustc reserves 1 MiB by default, 16 of the 17 pages of the initial memory of
 * an instance, and the main thread and the decode worker each have one. The
 * code needs far less: its decoders are iterative and run in 8 KiB, so 64 KiB
 * leaves ample headroom (and the debug builds, with their larger frames, run
 * in it too). An overflow runs off the bottom of linear memory and traps
 * instead of corrupting the heap.
 */
const stackSize = '-C link-arg=-zstack-size=65536';

build(
  'client',
  `-C opt-level=3 -C target_feature=+bulk-memory,+sign-ext,+simd128,+reference-types,+nontrapping-fptoint,+mutable-globals ${stackSize}`,
  '',
  '-O4 --enable-bulk-memory-opt --enable-sign-ext --enable-simd --enable-reference-types --enable-nontrapping-float-to-int --enable-mutable-globals',
);
build(
  'client',
  `-C opt-level=z -C target_feature=+bulk-memory -C strip=symbols ${stackSize}`,
  '',
  '-Oz --enable-nontrapping-float-to-int',
  'web',
  'client_legacy',
);
build(
  'server',
  `-C opt-level=3 -C target_feature=+bulk-memory,+sign-ext,+simd128,+reference-types,+nontrapping-fptoint,+mutable-globals ${stackSize}`,
  '',
  '-O4 --enable-bulk-memory-opt --enable-sign-ext --enable-simd --enable-reference-types --enable-nontrapping-float-to-int --enable-mutable-globals',
  'experimental-nodejs-module',
);
// `bundler` emits an "async wasm module" glue (`import * as wasm from
// './encode_bg.wasm'`). It is consumed by a bundler on both platforms: rslib
// bundles it into `dist/encode_prod` for Node, and rspack/rsbuild handles it for
// the browser. Keeping a single glue is what lets `./encode` serve both.
build('encode', '', '', '--all-features', 'bundler');
