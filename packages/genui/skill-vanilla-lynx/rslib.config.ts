// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { defineConfig } from '@rslib/core';
import type { RslibConfig } from '@rslib/core';
import ts from 'typescript';

const packageDir = dirname(fileURLToPath(import.meta.url));
const localRequire = createRequire(import.meta.url);

// Legacy Radon, compiler-only, and timing globals declared in
// `@lynx-js/type-element-api` that are disallowed or absent on Fiber MTS.
const STRIPPED_ELEMENT_PAPI_GLOBALS = new Set<string>([
  '__AddEvent',
  '__AddTimingListener',
  '__BindPipelineIDWithTimingFlag',
  '__CreateFor',
  '__CreateGestureDetector',
  '__CreateIf',
  '__CreateStyleObject',
  '__GeneratePipelineOptions',
  '__MarkTiming',
  '__OnPipelineStart',
  '__SetLepusInitData',
  '__SetStaticStyle',
  '__SetStyleObject',
  '__UpdateForChildCount',
  '__UpdateIfNodeIndex',
  '__UpdateStyleObject',
]);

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
    ...formatLicenseBlock('htmlparser2 (MIT)', htmlparser2License),
    ...formatLicenseBlock('entities (BSD-2-Clause)', entitiesLicense),
    ' */',
  ].join('\n');
}

function findInstalledFile(
  startDir: string,
  relativeNodeModulesPath: string,
): string {
  let current = startDir;
  for (;;) {
    const candidate = resolve(current, 'node_modules', relativeNodeModulesPath);
    if (existsSync(candidate)) {
      return candidate;
    }
    const parent = dirname(current);
    if (parent === current) {
      throw new Error(
        `Could not locate node_modules/${relativeNodeModulesPath} from ${startDir}`,
      );
    }
    current = parent;
  }
}

function buildElementPapiDts(): string {
  const rawApiDts = readFileSync(
    findInstalledFile(
      packageDir,
      '@lynx-js/type-element-api/types/element-api.d.ts',
    ),
    'utf8',
  );
  const sourceFile = ts.createSourceFile(
    'element-api.d.ts',
    rawApiDts,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );

  const edits: Array<{ start: number; end: number; replacement: string }> = [];
  const strippedFound = new Set<string>();
  let narrowedSetInlineStyles = false;

  const visit = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node) && node.name !== undefined) {
      const name = node.name.text;
      if (STRIPPED_ELEMENT_PAPI_GLOBALS.has(name)) {
        strippedFound.add(name);
        edits.push({
          start: node.getFullStart(),
          end: node.getEnd(),
          replacement: '',
        });
        return;
      }
      if (name === '__SetInlineStyles' && node.parameters.length >= 2) {
        const valueParam = node.parameters[1]!;
        if (valueParam.type !== undefined) {
          narrowedSetInlineStyles = true;
          edits.push({
            start: valueParam.type.getStart(sourceFile),
            end: valueParam.type.getEnd(),
            replacement: 'string | Record<string, unknown>',
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);

  const missingStrips = [...STRIPPED_ELEMENT_PAPI_GLOBALS].filter(
    (name) => !strippedFound.has(name),
  );
  if (missingStrips.length > 0) {
    throw new Error(
      `Expected declarations not found in @lynx-js/type-element-api: ${
        missingStrips.join(', ')
      }`,
    );
  }
  if (!narrowedSetInlineStyles) {
    throw new Error(
      'Failed to narrow __SetInlineStyles parameter type in @lynx-js/type-element-api.',
    );
  }

  edits.sort((a, b) => b.start - a.start);
  let trimmed = rawApiDts;
  for (const edit of edits) {
    trimmed = `${trimmed.slice(0, edit.start)}${edit.replacement}${
      trimmed.slice(edit.end)
    }`;
  }

  const extrasPath = resolve(
    packageDir,
    'src/type-env/element-papi-extras.d.ts',
  );
  const extras = readFileSync(extrasPath, 'utf8').trim();
  return `${trimmed.trimEnd()}\n\n${extras}\n`;
}

function copyDtsTree(srcRoot: string, destRoot: string): void {
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const fullPath = resolve(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile() && entry.name.endsWith('.d.ts')) {
        const target = resolve(destRoot, relative(srcRoot, fullPath));
        mkdirSync(dirname(target), { recursive: true });
        copyFileSync(fullPath, target);
      }
    }
  };
  walk(srcRoot);
}

function emitBundledTypeEnv(): void {
  const typesOutDir = resolve(packageDir, 'scripts/types');
  rmSync(typesOutDir, { recursive: true, force: true });
  mkdirSync(typesOutDir, { recursive: true });

  copyFileSync(
    resolve(packageDir, 'src/type-env/mts-ambient.d.ts'),
    resolve(typesOutDir, 'mts-ambient.d.ts'),
  );
  copyFileSync(
    resolve(packageDir, 'src/type-env/bts-ambient.d.ts'),
    resolve(typesOutDir, 'bts-ambient.d.ts'),
  );
  writeFileSync(
    resolve(typesOutDir, 'element-papi.d.ts'),
    buildElementPapiDts(),
    'utf8',
  );

  const lynxRuntimePkgPath = localRequire.resolve(
    '@lynx-js/lynx-runtime/package.json',
  );
  const lynxRuntimeDist = resolve(dirname(lynxRuntimePkgPath), 'dist');
  copyDtsTree(lynxRuntimeDist, resolve(typesOutDir, 'lynx-runtime'));
}

function loadLynxCssPropertyNames(): string[] {
  const indexPath = localRequire.resolve(
    '@lynx-js/css-defines/property_index.json',
  );
  const entries = JSON.parse(readFileSync(indexPath, 'utf8')) as Array<{
    name?: string;
  }>;
  const names = entries
    .map((entry) => entry.name)
    .filter((name): name is string =>
      typeof name === 'string' && name.length > 0
    )
    .map((name) => name.toLowerCase())
    .sort();
  if (names.length < 100) {
    throw new Error(
      `Expected Lynx CSS property definitions from @lynx-js/css-defines, found ${names.length}`,
    );
  }
  return names;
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
        define: {
          __LYNX_CSS_PROPERTIES__: JSON.stringify(loadLynxCssPropertyNames()),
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
      name: 'embed-third-party-licenses-and-type-env',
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
          emitBundledTypeEnv();
        });
      },
    },
  ],
});

export default config;
