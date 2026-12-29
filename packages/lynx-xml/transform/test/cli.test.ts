// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { spawn, spawnSync } from 'node:child_process';
import {
  linkSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib';

import { describe, expect, it } from '@rstest/core';

import { parseLynxXML } from '@lynx-js/lynx-xml/parser';
import { compileLynxXMLPage } from '@lynx-js/lynx-xml/transform';

const cli = fileURLToPath(new URL('../../bin/lynxml.mjs', import.meta.url));
const resolveResourcesModuleUrl = pathToFileURL(
  fileURLToPath(new URL('../../bin/resolveResources.mjs', import.meta.url)),
).href;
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

function runAsync(
  args: string[],
  input = '',
  cwd = process.cwd(),
  timeoutMs = 10_000,
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, 'build', ...args], {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`CLI timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
    child.stdin.end(input);
  });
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

  it('resolves external resources via --map offline and rejects unmapped URLs without --allow-remote', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lynxml-map-'));
    try {
      const runtimeFile = join(dir, 'mts.js');
      const styleFile = join(dir, 'theme.css');
      writeFileSync(runtimeFile, 'var LynxRuntime = { ok: true };');
      writeFileSync(styleFile, '.card { color: green; }');

      const xml = `<!doctype lynx>
<lynx engine-version="4.2">
  <style src="https://example.org/theme.css"/>
  <page class="card"><text>Hello</text></page>
  <script thread="main" src="https://example.org/mts.js?v=1&amp;mode=prod"></script>
  <script thread="main">use(LynxRuntime)</script>
</lynx>`;

      // Unmapped URL fails cleanly with actionable guidance and redacts query values.
      const unmapped = run(['--target', 'lynx', '--merge-resources', '-'], xml);
      expect(unmapped.status).toBe(1);
      expect(unmapped.stderr).toContain('Unresolved external resource:');
      expect(unmapped.stderr).toContain('--map');
      expect(unmapped.stderr).toContain('--allow-remote');

      const unmappedSecret = run(
        ['--target', 'lynx', '--merge-resources', '-'],
        '<lynx engine-version="4.2"><page/><script thread="main" src="https://user:secret@example.org/mts.js?token=abc123#frag-token"/></lynx>',
      );
      expect(unmappedSecret.status).toBe(1);
      expect(unmappedSecret.stderr).toContain(
        'https://example.org/mts.js?...#...',
      );
      expect(unmappedSecret.stderr).not.toContain('secret');
      expect(unmappedSecret.stderr).not.toContain('abc123');
      expect(unmappedSecret.stderr).not.toContain('frag-token');

      const opaqueData = run(
        ['--target', 'lynx', '--merge-resources', '--allow-remote', '-'],
        '<lynx engine-version="4.2"><page/><script thread="main" src="data:text/javascript,secretPayload()"/></lynx>',
      );
      expect(opaqueData.status).toBe(1);
      expect(opaqueData.stderr).toContain('data:...');
      expect(opaqueData.stderr).not.toContain('secretPayload');

      // --map and --allow-remote require --merge-resources and fail on check.
      expect(
        run(
          ['--target', 'lynx', '--allow-remote', '-'],
          xml,
        ).status,
      ).toBe(1);
      expect(
        runCommand('check', ['--allow-remote', '-'], xml).status,
      ).toBe(1);
      expect(
        run(
          ['--target', 'lynx', '--merge-resources', '--map', 'bad-value', '-'],
          xml,
        ).status,
      ).toBe(1);

      // Offline build with --map preserves query-string `=` in mapped URLs.
      const mapped = run(
        [
          '--target',
          'lynx',
          '--merge-resources',
          '--map',
          `https://example.org/theme.css=${styleFile}`,
          '--map',
          `https://example.org/mts.js?v=1&mode=prod=${runtimeFile}`,
          '-',
        ],
        xml,
      );
      expect(mapped.status, mapped.stderr).toBe(0);
      const doc = parseLynxXML(mapped.stdout);
      if (!doc.success) throw new Error(doc.error.formattedMessage);
      expect(doc.style).toBe('.card { color: green; }');
      expect(doc.mainThreadScript).toContain('__CreatePage("0", 0)');
      expect(doc.mainThreadScript).toContain(
        'var LynxRuntime = { ok: true };\n;\nuse(LynxRuntime)',
      );

      // Refuses to overwrite a mapped input file (direct path or hard link).
      const runtimeLink = join(dir, 'mts-link.js');
      linkSync(runtimeFile, runtimeLink);
      for (const outTarget of [runtimeFile, runtimeLink]) {
        const overwrite = run(
          [
            '--target',
            'lynx',
            '--merge-resources',
            '--map',
            `https://example.org/theme.css=${styleFile}`,
            '--map',
            `https://example.org/mts.js?v=1&mode=prod=${runtimeFile}`,
            '-',
            '-o',
            outTarget,
          ],
          xml,
        );
        expect(overwrite.status).toBe(1);
        expect(overwrite.stderr).toContain(
          'Input and output must be different files.',
        );
      }
      expect(readFileSync(runtimeFile, 'utf8')).toBe(
        'var LynxRuntime = { ok: true };',
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fetches unmapped http(s) resources when --allow-remote is passed and prefers --map', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lynxml-remote-'));
    const hits: string[] = [];
    const activeTimers = new Set<ReturnType<typeof setInterval>>();
    const server = createServer((req, res) => {
      hits.push(req.url ?? '');
      if (req.url === '/mts.js') {
        res.writeHead(200, { 'content-type': 'text/javascript' });
        res.end('var LynxRuntime = { fromRemote: true };');
        return;
      }
      if (req.url === '/gzip.js') {
        res.writeHead(200, {
          'content-type': 'text/javascript',
          'content-encoding': 'gzip',
        });
        res.end(gzipSync('var Gzipped = 1;'));
        return;
      }
      if (req.url === '/deflate.js') {
        res.writeHead(200, {
          'content-type': 'text/javascript',
          'content-encoding': 'deflate',
        });
        res.end(deflateSync('var Deflated = 1;'));
        return;
      }
      if (req.url === '/br.js') {
        res.writeHead(200, {
          'content-type': 'text/javascript',
          'content-encoding': 'br',
        });
        res.end(brotliCompressSync('var Brotlied = 1;'));
        return;
      }
      if (req.url === '/gzip-bomb.js') {
        res.writeHead(200, {
          'content-type': 'text/javascript',
          'content-encoding': 'gzip',
        });
        res.end(gzipSync(Buffer.alloc(6 * 1024 * 1024, 'a')));
        return;
      }
      if (req.url === '/deflate-stalled.js') {
        const compressed = deflateSync('var Stalled = 1;');
        res.writeHead(200, {
          'content-type': 'text/javascript',
          'content-encoding': 'deflate',
          'content-length': String(compressed.byteLength + 100),
        });
        res.write(compressed);
        return;
      }
      if (req.url === '/status-304') {
        res.writeHead(304, { location: '/mts.js' });
        res.end();
        return;
      }
      if (req.url === '/redirect-relative') {
        res.writeHead(302, { location: './mts.js' });
        res.write('redirecting...');
        const timer = setInterval(() => {
          if (!res.destroyed) res.write('.');
        }, 25);
        activeTimers.add(timer);
        res.on('close', () => {
          clearInterval(timer);
          activeTimers.delete(timer);
        });
        return;
      }
      if (req.url === '/redirect-mapped') {
        res.writeHead(302, { location: '/override.js' });
        res.end();
        return;
      }
      if (req.url === '/redirect-loop') {
        res.writeHead(302, { location: '/redirect-loop' });
        res.end();
        return;
      }
      if (req.url === '/redirect-file') {
        res.writeHead(302, { location: 'file:///etc/passwd' });
        res.end();
        return;
      }
      if (req.url === '/partial.js') {
        res.writeHead(206, { 'content-type': 'text/javascript' });
        res.end('var partial =');
        return;
      }
      if (req.url === '/bad-utf8.js') {
        res.writeHead(200, { 'content-type': 'text/javascript' });
        res.end(Buffer.from([0xff, 0xfe, 0x80]));
        return;
      }
      if (req.url === '/oversized.js') {
        res.writeHead(200, { 'content-type': 'text/javascript' });
        const chunk = Buffer.alloc(1024 * 1024, 'a');
        for (let i = 0; i < 6; i++) {
          res.write(chunk);
        }
        res.end();
        return;
      }
      if (req.url === '/drip.js') {
        res.writeHead(200, { 'content-type': 'text/javascript' });
        res.write('a');
        const timer = setInterval(() => {
          if (!res.destroyed) res.write('a');
        }, 40);
        activeTimers.add(timer);
        res.on('close', () => {
          clearInterval(timer);
          activeTimers.delete(timer);
        });
        return;
      }
      if (req.url === '/streaming-404') {
        res.writeHead(404);
        res.write('not found');
        const timer = setInterval(() => {
          if (!res.destroyed) res.write('.');
        }, 25);
        activeTimers.add(timer);
        res.on('close', () => {
          clearInterval(timer);
          activeTimers.delete(timer);
        });
        return;
      }
      if (req.url === '/override.js') {
        res.writeHead(500);
        res.end('should not be fetched');
        return;
      }
      res.writeHead(404);
      res.end('not found');
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    try {
      const localOverride = join(dir, 'override.js');
      writeFileSync(localOverride, 'var localOverride = 1;');

      const xml = `<!doctype lynx>
<lynx engine-version="4.2">
  <page><text>Hi</text></page>
  <script thread="main" src="${base}/mts.js"></script>
  <script thread="main" src="${base}/override.js"></script>
  <script thread="main" src="${base}/mts.js"></script>
  <script thread="main">boot()</script>
</lynx>`;

      const built = await runAsync(
        [
          '--target',
          'lynx',
          '--merge-resources',
          '--allow-remote',
          '--map',
          `${base}/override.js=${localOverride}`,
          '-',
        ],
        xml,
      );
      expect(built.status, built.stderr).toBe(0);
      // Repeated URL is fetched once, and mapped URL is never fetched.
      expect(hits).toEqual(['/mts.js']);
      const doc = parseLynxXML(built.stdout);
      if (!doc.success) throw new Error(doc.error.formattedMessage);
      expect(doc.mainThreadScript).toContain(
        'var LynxRuntime = { fromRemote: true };\n;\nvar localOverride = 1;\n;\nvar LynxRuntime = { fromRemote: true };\n;\nboot()',
      );

      // Decompresses gzip, deflate, and brotli responses cleanly.
      for (
        const [path, expectedSnippet] of [
          ['/gzip.js', 'var Gzipped = 1;'],
          ['/deflate.js', 'var Deflated = 1;'],
          ['/br.js', 'var Brotlied = 1;'],
        ] as const
      ) {
        const decoded = await runAsync(
          ['--target', 'lynx', '--merge-resources', '--allow-remote', '-'],
          `<lynx engine-version="4.2"><page/><script thread="main" src="${base}${path}"></script></lynx>`,
        );
        expect(decoded.status, decoded.stderr).toBe(0);
        expect(decoded.stdout).toContain(expectedSnippet);
      }

      // Follows relative redirects (closing discarded redirect stream) and honors --map on redirect targets.
      hits.length = 0;
      const redirected = await runAsync(
        [
          '--target',
          'lynx',
          '--merge-resources',
          '--allow-remote',
          '--map',
          `${base}/override.js=${localOverride}`,
          '-',
        ],
        `<lynx engine-version="4.2"><page/><script thread="main" src="${base}/redirect-relative"></script><script thread="main" src="${base}/redirect-mapped"></script></lynx>`,
      );
      expect(redirected.status, redirected.stderr).toBe(0);
      expect(hits).toEqual([
        '/redirect-relative',
        '/mts.js',
        '/redirect-mapped',
      ]);
      expect(redirected.stdout).toContain(
        'var LynxRuntime = { fromRemote: true };',
      );
      expect(redirected.stdout).toContain('var localOverride = 1;');

      // Streaming HTTP 404 rejects promptly without hanging on discarded body.
      const missing = await runAsync(
        ['--target', 'lynx', '--merge-resources', '--allow-remote', '-'],
        `<lynx engine-version="4.2"><page/><script thread="main" src="${base}/streaming-404"></script></lynx>`,
      );
      expect(missing.status).toBe(1);
      expect(missing.stderr).toContain('HTTP 404');

      // Rejects partial 206, 304 with Location, invalid UTF-8, oversized uncompressed & gzip streams, redirect loops, and non-http(s) redirects.
      for (
        const [path, expectedError] of [
          ['/partial.js', 'HTTP 206'],
          ['/status-304', 'HTTP 304'],
          ['/bad-utf8.js', 'Invalid UTF-8'],
          ['/oversized.js', 'byte limit'],
          ['/gzip-bomb.js', 'byte limit'],
          ['/redirect-loop', 'Too many redirects'],
          ['/redirect-file', 'Blocked redirect to non-http(s)'],
        ] as const
      ) {
        const failed = await runAsync(
          ['--target', 'lynx', '--merge-resources', '--allow-remote', '-'],
          `<lynx engine-version="4.2"><page/><script thread="main" src="${base}${path}"></script></lynx>`,
        );
        expect(failed.status, path).toBe(1);
        expect(failed.stderr, path).toContain(expectedError);
      }

      // Enforces total elapsed deadline on continuously trickling responses and stalled compressed responses.
      for (const path of ['/drip.js', '/deflate-stalled.js'] as const) {
        const timedOut = await new Promise<{
          status: number | null;
          stderr: string;
        }>((resolve, reject) => {
          const child = spawn(
            process.execPath,
            [
              '--input-type=module',
              '-e',
              `import { fetchRemoteResource } from ${
                JSON.stringify(resolveResourcesModuleUrl)
              };
await fetchRemoteResource(${
                JSON.stringify(`${base}${path}`)
              }, { timeoutMs: 150 });`,
            ],
            { stdio: ['ignore', 'pipe', 'pipe'] },
          );
          let stderr = '';
          child.stderr.setEncoding('utf8');
          child.stderr.on('data', (chunk: string) => {
            stderr += chunk;
          });
          child.on('error', reject);
          child.on('close', status => resolve({ status, stderr }));
        });
        expect(timedOut.status, path).toBe(1);
        expect(timedOut.stderr, path).toContain('Timed out fetching');
      }

      // Async external script fails before fetching.
      hits.length = 0;
      const asyncErr = await runAsync(
        ['--target', 'lynx', '--merge-resources', '--allow-remote', '-'],
        `<lynx engine-version="4.2"><page/><script thread="main" async src="${base}/mts.js"></script></lynx>`,
      );
      expect(asyncErr.status).toBe(1);
      expect(asyncErr.stderr).toContain('Cannot merge async main resource');
      expect(hits).toEqual([]);
    } finally {
      for (const timer of activeTimers) clearInterval(timer);
      server.closeAllConnections();
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
