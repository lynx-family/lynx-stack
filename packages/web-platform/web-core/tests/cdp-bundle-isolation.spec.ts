// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/**
 * Guarantees that `@lynx-js/web-core/cdp` adds strictly zero bytes to
 * `@lynx-js/web-core/client`, `./server`, `./encode`, and `client.prod.js`
 * when not explicitly imported by the application.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from '@rstest/core';

const packageRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

function collectTsFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const fullPath = path.join(dir, entry);
    const stat = statSync(fullPath);
    if (stat.isDirectory()) {
      results.push(...collectTsFiles(fullPath));
    } else if (entry.endsWith('.ts')) {
      results.push(fullPath);
    }
  }
  return results;
}

function stripComments(source: string): string {
  return source
    .replace(/\/\*[^]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');
}

describe('@lynx-js/web-core/cdp zero-overhead bundle isolation', () => {
  test('package.json exposes ./cdp without adding it to rsbuild client entry', () => {
    const pkgJson = JSON.parse(
      readFileSync(path.join(packageRoot, 'package.json'), 'utf8'),
    ) as {
      exports: Record<string, unknown>;
    };
    expect(pkgJson.exports['./cdp']).toEqual({
      types: './dist/cdp/index.d.ts',
      import: './dist/cdp/index.js',
      default: './dist/cdp/index.js',
    });

    const rsbuildConfig = stripComments(
      readFileSync(path.join(packageRoot, 'rsbuild.config.ts'), 'utf8'),
    );
    expect(rsbuildConfig).not.toContain('cdp');
  });

  test('no runtime module in client, server, common, or encode imports ts/cdp', () => {
    const nonCdpDirs = ['client', 'server', 'common', 'encode'].map((sub) =>
      path.join(packageRoot, 'ts', sub)
    );
    const files = [
      path.join(packageRoot, 'ts', 'constants.ts'),
      path.join(packageRoot, 'ts', 'animax.ts'),
      ...nonCdpDirs.flatMap((dir) => collectTsFiles(dir)),
    ];

    expect(files.length).toBeGreaterThan(20);

    for (const file of files) {
      const code = stripComments(readFileSync(file, 'utf8'));
      expect(code).not.toMatch(/['"][^'"]*\/cdp(?:\/|['"])/);
    }
  });

  test('ts/cdp/index.ts does not import runtime code from ts/client or binary/encode', () => {
    const cdpIndex = stripComments(
      readFileSync(path.join(packageRoot, 'ts', 'cdp', 'index.ts'), 'utf8'),
    );
    // Only `declare module` or `import type` may reference LynxView; no runtime value import.
    expect(cdpIndex).not.toMatch(
      /^\s*import\s+(?!type\b)[^\n]*'\.\.\/client\//m,
    );
    expect(cdpIndex).not.toMatch(/binary\/encode/);
  });
});
