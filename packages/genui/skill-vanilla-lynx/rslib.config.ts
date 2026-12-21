// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { defineConfig } from '@rslib/core';
import type { RslibConfig } from '@rslib/core';

const packageDir = dirname(fileURLToPath(import.meta.url));
const localRequire = createRequire(import.meta.url);

function findPackageDir(entryPath: string): string {
  let current = dirname(entryPath);
  for (;;) {
    if (existsSync(resolve(current, 'package.json'))) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) {
      throw new Error(`Could not locate package.json for ${entryPath}`);
    }
    current = parent;
  }
}

function readPackageFile(
  req: NodeJS.Require,
  specifier: string,
  relativeFile: string,
): string {
  const entryPath = req.resolve(specifier);
  return readFileSync(resolve(findPackageDir(entryPath), relativeFile), 'utf8')
    .trim();
}

function formatLicenseBlock(title: string, text: string): string[] {
  return [
    ' *',
    ` * --- ${title} ---`,
    ...text.split('\n').map((line) => (line ? ` * ${line}` : ' *')),
  ];
}

function buildBundledLicenseHeader(): string {
  const acornLicense = readPackageFile(localRequire, 'acorn', 'LICENSE');
  const eslintScopePkgPath = localRequire.resolve(
    'eslint-scope-9/package.json',
  );
  const eslintScopeRequire = createRequire(eslintScopePkgPath);
  const eslintScopeLicense = readFileSync(
    resolve(dirname(eslintScopePkgPath), 'LICENSE'),
    'utf8',
  ).trim();
  const estraverseLicense = readPackageFile(
    eslintScopeRequire,
    'estraverse',
    'LICENSE.BSD',
  );
  const lynxXmlPkgPath = localRequire.resolve(
    '@lynx-js/lynx-xml/package.json',
  );
  const lynxXmlRequire = createRequire(lynxXmlPkgPath);
  const htmlparser2License = readPackageFile(
    lynxXmlRequire,
    'htmlparser2',
    'LICENSE',
  );
  const entitiesLicense = readPackageFile(
    lynxXmlRequire,
    'entities/decode',
    'LICENSE',
  );

  return [
    '// Copyright 2026 The Lynx Authors. All rights reserved.',
    '// Licensed under the Apache License Version 2.0 that can be found in the',
    '// LICENSE file in the root directory of this source tree.',
    '',
    '/*!',
    ' * Bundled third-party software notices:',
    ...formatLicenseBlock('acorn (MIT)', acornLicense),
    ...formatLicenseBlock('eslint-scope (BSD-2-Clause)', eslintScopeLicense),
    ' *',
    ' * --- estraverse & esrecurse (BSD-2-Clause) ---',
    ' * Copyright (C) 2012-2014 Yusuke Suzuki <utatane.tea@gmail.com>',
    ' * Copyright (C) 2012 Ariya Hidayat <ariya.hidayat@gmail.com>',
    ' *',
    ...estraverseLicense
      .split('\n')
      .map((line) => (line ? ` * ${line}` : ' *')),
    ...formatLicenseBlock('htmlparser2 (MIT)', htmlparser2License),
    ...formatLicenseBlock('entities (BSD-2-Clause)', entitiesLicense),
    ' */',
  ].join('\n');
}

const config: RslibConfig = defineConfig({
  lib: [
    {
      format: 'esm',
      syntax: ['node 18'],
      dts: false,
      source: {
        entry: {
          'check-lynxml': './src/check-lynxml.ts',
        },
      },
      output: {
        filename: {
          js: '[name].mjs',
        },
        distPath: './scripts',
      },
      autoExtension: false,
    },
  ],
  output: {
    target: 'node',
  },
  plugins: [
    {
      name: 'embed-third-party-licenses',
      setup(api) {
        api.onAfterBuild(() => {
          const outFile = resolve(packageDir, 'scripts/check-lynxml.mjs');
          const content = readFileSync(outFile, 'utf8');
          const header = buildBundledLicenseHeader();
          const shebang = '#!/usr/bin/env node\n';
          const updated = content.startsWith(shebang)
            ? `${shebang}${header}\n${content.slice(shebang.length)}`
            : `${shebang}${header}\n${content}`;
          writeFileSync(outFile, updated, 'utf8');
        });
      },
    },
  ],
});

export default config;
