// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from '@rstest/core';

import { compileLynxXMLPage } from '@lynx-js/lynx-xml/transform';

const cli = fileURLToPath(new URL('../../bin/lynxml.mjs', import.meta.url));
const source =
  '<lynx engine-version="4.2"><page><text>Hello</text></page></lynx>';

function run(args: string[], input = '', cwd = process.cwd()) {
  return spawnSync(process.execPath, [cli, 'build', ...args], {
    cwd,
    input,
    encoding: 'utf8',
  });
}

describe('lynxml build', () => {
  it('requires a supported target before reading a page', () => {
    for (const args of [['-'], ['--target', 'native', '-']]) {
      const result = run(args, source);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('--target lynx');
      expect(result.stdout).toBe('');
    }
  });

  it('selects a page only when the current directory has exactly one input', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lynxml-'));
    try {
      const build = () => run(['--target', 'lynx'], '', dir);
      expect(build().status).toBe(1);
      writeFileSync(join(dir, 'card.page.lynxml'), source);
      expect(build().status).toBe(0);
      expect(readFileSync(join(dir, 'card.lynxml'), 'utf8')).toContain(
        '__CreatePage',
      );
      writeFileSync(join(dir, 'other.page.lynxml'), source);
      const ambiguous = build();
      expect(ambiguous.status).toBe(1);
      expect(ambiguous.stderr).toContain('Specify an input file');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('writes only the compiled document to stdout when used in a pipe', () => {
    const result = run(['--target', 'lynx', '-'], source);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(compileLynxXMLPage(source)).toEqual({
      success: true,
      xml: result.stdout,
    });
  });

  it('derives the sibling filename, supports explicit output and preserves files on error', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lynxml-'));
    try {
      const input = join(dir, 'card.page.lynxml');
      const output = join(dir, 'card.lynxml');
      writeFileSync(input, source);
      expect(run(['--target', 'lynx', input]).status).toBe(0);
      const xml = readFileSync(output, 'utf8');
      expect(xml).toContain('__CreatePage');
      expect(run([input, '--target=lynx', '-o', '-']).stdout).toBe(xml);

      const sameFile = run(['--target', 'lynx', input, '--output', input]);
      expect(sameFile.status).toBe(1);
      expect(readFileSync(input, 'utf8')).toBe(source);

      const invalid = run(['--target', 'lynx', '-', '-o', output], '<broken>');
      expect(invalid.status).toBe(1);
      expect(invalid.stderr).toContain('invalid TemplateBundle XML');
      expect(invalid.stdout).toBe('');
      expect(readFileSync(output, 'utf8')).toBe(xml);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
