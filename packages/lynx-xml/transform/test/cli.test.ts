// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { spawnSync } from 'node:child_process';
import {
  linkSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from '@rstest/core';

import { compileLynxXMLPage } from '@lynx-js/lynx-xml/transform';

const cli = fileURLToPath(new URL('../../bin/lynxml.mjs', import.meta.url));
const examplesDir = fileURLToPath(
  new URL('../../skills/lynx-xml/assets/examples', import.meta.url),
);
const source =
  '<lynx engine-version="4.2"><page><text>Hello</text></page></lynx>';

function runCommand(
  command: string,
  args: string[],
  input = '',
  cwd = process.cwd(),
) {
  return spawnSync(process.execPath, [cli, command, ...args], {
    cwd,
    input,
    encoding: 'utf8',
  });
}

function run(args: string[], input = '', cwd = process.cwd()) {
  return runCommand('build', args, input, cwd);
}

describe('lynxml check', () => {
  it('validates files and stdin without emitting output', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lynxml-check-'));
    try {
      const file = join(dir, 'card.lynxml');
      writeFileSync(file, source);
      const fromFile = runCommand('check', [file]);
      expect(fromFile.status).toBe(0);
      expect(fromFile.stdout).toBe('');
      expect(fromFile.stderr).toBe('');

      const fromStdin = runCommand(
        'check',
        ['-'],
        '<lynx engine-version="4.2"><script thread="main">run()</script></lynx>',
      );
      expect(fromStdin.status).toBe(0);
      expect(fromStdin.stdout).toBe('');
      expect(fromStdin.stderr).toBe('');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('validates every bundled skill example', () => {
    const files = readdirSync(examplesDir).filter((name) =>
      name.endsWith('.lynxml')
    );
    expect(files.length).toBeGreaterThan(0);
    for (const name of files) {
      const result = runCommand('check', [join(examplesDir, name)]);
      expect(result.status, `${name}: ${result.stderr}`).toBe(0);
    }
  });

  it('rejects missing input, build flags, syntax errors, and invalid <page> markup', () => {
    expect(runCommand('check', []).status).toBe(1);
    expect(runCommand('check', ['--target', 'lynx', '-'], source).status).toBe(
      1,
    );
    expect(runCommand('check', ['-o', '-', '-'], source).status).toBe(1);

    const syntaxError = runCommand('check', ['-'], '<broken>');
    expect(syntaxError.status).toBe(1);
    expect(syntaxError.stderr).toContain('invalid TemplateBundle XML');

    const pageError = runCommand(
      'check',
      ['-'],
      '<lynx engine-version="4.2"><page><view>bare</view></page></lynx>',
    );
    expect(pageError.status).toBe(1);
    expect(pageError.stderr).toContain('must be wrapped in \'<text>\'');
  });
});

describe('lynxml build', () => {
  it('can preserve native pages or merge resources for older hosts', () => {
    const xml = source.replace(
      '</lynx>',
      '<script thread="main">first()</script><script thread="main">second()</script></lynx>',
    );
    const native = run(['--target', 'lynx', '--preserve-page', '-'], xml);
    expect(native.status).toBe(0);
    expect(native.stdout).toBe(xml);
    const merged = run(['--target', 'lynx', '--merge-resources', '-'], xml);
    expect(merged.status).toBe(0);
    expect(merged.stdout).toContain('__CreatePage');
    expect(merged.stdout).toContain('first()\n;\nsecond()');
    for (const flag of ['--merge-resources', '--preserve-page']) {
      expect(runCommand('check', [flag, '-'], xml).status).toBe(1);
    }
  });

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
      writeFileSync(output, 'stale');
      expect(run(['--target', 'lynx', input]).status).toBe(0);
      expect(readFileSync(output, 'utf8')).toBe(xml);
      expect(run([input, '--target=lynx', '-o', '-']).stdout).toBe(xml);

      const sameFile = run(['--target', 'lynx', input, '--output', input]);
      expect(sameFile.status).toBe(1);
      expect(sameFile.stderr).toContain(
        'Input and output must be different files.',
      );
      expect(readFileSync(input, 'utf8')).toBe(source);

      const hardLink = join(dir, 'hardlink.lynxml');
      linkSync(input, hardLink);
      const sameHardLink = run([
        '--target',
        'lynx',
        input,
        '--output',
        hardLink,
      ]);
      expect(sameHardLink.status).toBe(1);
      expect(sameHardLink.stderr).toContain(
        'Input and output must be different files.',
      );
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
