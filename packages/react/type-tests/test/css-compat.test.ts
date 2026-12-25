// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from '@rstest/core';

import {
  compileProbes,
  extractCssDeclarations,
  runCssUsageMatrix,
  runScenarioSuite,
  verifyTypesVersionSync,
} from '../src/compiler.js';
import { buildRealWorldScenarios, loadEngineCssSpec } from '../src/fixtures.js';

const PACKAGE_ROOT = resolve(
  fileURLToPath(new URL('..', import.meta.url)),
);

function copyDirSync(srcDir: string, destDir: string): void {
  mkdirSync(destDir, { recursive: true });
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = join(srcDir, entry.name);
    const destPath = join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyDirSync(srcPath, destPath);
    } else if (entry.isFile()) {
      copyFileSync(srcPath, destPath);
    }
  }
}

describe('ReactLynx CSS consumer type compatibility', () => {
  const declarations = extractCssDeclarations();

  test('keeps @lynx-js/types version synchronized with @lynx-js/react', () => {
    expect(() => {
      verifyTypesVersionSync();
    }).not.toThrow();
  });

  test('matches expanded CSSProperties declaration snapshot', async () => {
    expect(declarations.propertyNames.length).toBeGreaterThan(800);
    await expect(declarations.snapshotText).toMatchFileSnapshot(
      './__snapshots__/css-declarations.snap',
    );
  });

  test('covers 100% of engine and declared CSS properties across consumer usage patterns', async () => {
    const engineSpec = loadEngineCssSpec();
    const expectedUnion = new Set([
      ...engineSpec.properties.map((p) => p.camel),
      ...declarations.propertyNames,
    ]);

    const matrix = runCssUsageMatrix(declarations.propertyNames);
    expect(matrix.allProperties.length).toBe(expectedUnion.size);

    await expect(matrix.snapshotText).toMatchFileSnapshot(
      './__snapshots__/css-usage.snap',
    );
  });

  test('matches real-world ReactLynx CSS scenarios and strict compiler options snapshot', async () => {
    const scenarios = buildRealWorldScenarios();
    const report = runScenarioSuite(scenarios);
    await expect(report).toMatchFileSnapshot(
      './__snapshots__/css-scenarios.snap',
    );
  });

  test('detects property removal, variable-breaking narrowing, numeric loss, and index-signature widening', () => {
    const subset = new Set(['display', 'flexShrink', 'overflow', 'width']);
    const baselineDecl = extractCssDeclarations();
    const baselineUsage = runCssUsageMatrix(
      baselineDecl.propertyNames,
      subset,
    );

    const originalTypesRoot = realpathSync(
      join(PACKAGE_ROOT, 'node_modules/@lynx-js/types'),
    );
    const dir = mkdtempSync(join(tmpdir(), 'react-css-mutant-'));

    try {
      // Clone the full @lynx-js/types package so internal relative imports
      // (such as StandardProps['style'] -> ./csstype) pick up the mutated CSSProperties.
      copyDirSync(originalTypesRoot, dir);
      const csstypeFile = join(dir, 'types/common/csstype.d.ts');
      const typesRequire = createRequire(join(originalTypesRoot, 'package.json'));
      const csstypeDepEntry = join(
        dirname(typesRequire.resolve('csstype/package.json')),
        'index.d.ts',
      );

      const mutantEntry = join(dir, 'types/index.d.ts');
      const mutantOptions = {
        paths: {
          '@lynx-js/types': [mutantEntry],
          csstype: [csstypeDepEntry],
        },
      };

      // Rewrite csstype.d.ts export to simulate narrowing & property removal
      const makeCsstypeSource = (extraMember?: string): string =>
        [
          'import * as CSS from "csstype";',
          'export type Modify<T, R> = Omit<T, keyof R> & R;',
          'export type CSSProperties = Omit<CSS.Properties<string | number>, "display" | "overflow" | "flexShrink"> & {',
          '  // Narrowing overflow by dropping (string & {}) breaks unannotated style variables and spreads',
          '  overflow?: "hidden" | "visible";',
          '  // Dropping numeric support from unitless flexShrink breaks numeric style props',
          '  flexShrink?: "initial" | "inherit";',
          ...(extraMember ? [`  ${extraMember}`] : []),
          '};',
        ].join('\n');
      writeFileSync(csstypeFile, makeCsstypeSource());

      const mutatedDecl = extractCssDeclarations(mutantOptions);
      const mutatedUsage = runCssUsageMatrix(
        mutatedDecl.propertyNames,
        subset,
        mutantOptions,
      );

      // 1. Property removal is caught in declaration snapshot
      expect(mutatedDecl.propertyNames).not.toContain('display');
      expect(mutatedDecl.snapshotText).not.toBe(baselineDecl.snapshotText);

      // 2. Narrowing `overflow` drops `str:ok` and breaks unannotated variable & spread patterns on <view>
      expect(baselineUsage.snapshotText).toContain(
        '[overflow] (engine+types)\n  [types] num:TS2322, str:ok,',
      );
      expect(mutatedUsage.snapshotText).toContain(
        '[overflow] (engine+types)\n  [types] num:TS2322, str:TS2322,',
      );
      expect(mutatedUsage.snapshotText).toContain(
        '"hidden", "visible" => ok(inline,typed,const) | err(var:TS2322, spread:TS2322)',
      );

      // 3. Dropping number from `flexShrink` flips `num:ok` to `num:TS2322` and rejects `16`
      expect(baselineUsage.snapshotText).toContain(
        '[flexShrink] (engine+types)\n  [types] num:ok,',
      );
      expect(mutatedUsage.snapshotText).toContain(
        '[flexShrink] (engine+types)\n  [types] num:TS2322,',
      );

      // 4. Adding string or template-literal index signatures is captured in declarations
      writeFileSync(
        csstypeFile,
        makeCsstypeSource('[key: `--${string}`]: string | number | undefined;'),
      );
      const templateIndexDecl = extractCssDeclarations(mutantOptions);
      expect(templateIndexDecl.snapshotText).toContain(
        '[index:`--${string}`] number | string | undefined',
      );

      writeFileSync(csstypeFile, makeCsstypeSource('[key: string]: unknown;'));
      const widenedDecl = extractCssDeclarations(mutantOptions);
      expect(widenedDecl.snapshotText).toContain('[index:string] unknown');

      const typoProbe = [
        { id: 'typo', code: '<view style={{ unknownStyleProp: 100 }} />;' },
      ];
      expect(compileProbes(typoProbe).get(0)).toBe('TS2353');
      expect(compileProbes(typoProbe, mutantOptions).get(0)).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
