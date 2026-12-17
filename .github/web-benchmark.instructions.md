---
applyTo: "packages/web-platform/web-core-e2e/{package.json,vitest.bench.config.ts,bench/**}"
---

Keep the Web server benchmarks on the root-owned Vitest and CodSpeed toolchain, as with the React transform benchmarks. Do not add a separate package-local Vitest dependency while the CodSpeed plugin is resolved from the workspace root: pnpm peer contexts can create different physical Vitest instances at the same version, and each instance owns its own benchmark callback registry.

Verify changes through the CodSpeed analysis runner as well as ordinary Vitest benchmarks. `CI=1 CODSPEED_ENV=1 CODSPEED_RUNNER_MODE=simulation corepack pnpm --filter @lynx-js/web-core-e2e bench --run` exercises the runner and all benchmark callbacks locally without collecting a real performance profile. Actual simulation and walltime measurements remain the hosted CodSpeed job's responsibility.
