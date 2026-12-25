// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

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
    if (statSync(fullPath).isDirectory()) {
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

  test('ts/cdp never pulls @lynx-js/css-serializer or binary/encode onto the main thread', () => {
    const cdpFiles = collectTsFiles(path.join(packageRoot, 'ts', 'cdp'));
    expect(cdpFiles.length).toBeGreaterThan(0);

    for (const file of cdpFiles) {
      const code = stripComments(readFileSync(file, 'utf8'));
      expect(code).not.toContain('@lynx-js/css-serializer');
      expect(code).not.toMatch(/binary\/encode/);
    }
  });
});
