// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createRslib } from '@rslib/core';
import { expect, it, onTestFinished, rstest } from '@rstest/core';

import { pluginIslands } from '@lynx-js/islands/rsbuild';
import { defineExternalBundleRslibConfig } from '@lynx-js/lynx-bundle-rslib-config';
import { pluginLynx } from '@lynx-js/rsbuild-plugin';
import { decode_napi, decode_wasm } from '@lynx-js/tasm';

async function tempDir() {
  const root = await mkdtemp(path.join(tmpdir(), 'lynxml-version-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function writeXml(file, version) {
  await writeFile(
    file,
    `<lynx engine-version="${version}"><script thread="main">module.exports = {};</script></lynx>`,
  );
}

async function build(config) {
  const rslib = await createRslib({
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    config,
  });
  const result = await rslib.build();
  await result.close();
  return result.stats.toJson({ all: false, warnings: true }).warnings.map(
    warning => warning.message,
  );
}

async function readVersion(file) {
  const decode = process.platform === 'win32' ? decode_wasm : decode_napi;
  return decode(await readFile(file))['engine-version'];
}

it('checks each inline resource against its own external bundle', async () => {
  const root = await tempDir();
  const entry = path.join(root, 'card.lynxml');
  await writeXml(entry, '3.9');
  const libs = [];
  for (const [id, version] of [['first', '3.5'], ['second', '3.9']]) {
    const badge = path.join(root, `${id}-badge.lynxml`);
    await writeXml(badge, version);
    const { lib: [lib], plugins } = defineExternalBundleRslibConfig({
      id,
      source: { entry: { card: entry } },
      output: { distPath: { root: path.join(root, id) } },
      performance: { buildCache: false },
      plugins: [pluginLynx(), pluginIslands({ inline: { badge } })],
    }, { enableJsBytecode: false });
    libs.push({ ...lib, id, plugins: [...lib.plugins, ...plugins] });
  }
  const warnings = await build({ lib: libs });
  expect(
    warnings.filter(message =>
      message.includes('[pluginIslands] Ignoring engine-version')
    ),
  ).toEqual([
    expect.stringMatching(
      /"3\.5" from inline LynXML .*first-badge\.lynxml; first\.lynx\.bundle uses the host engineVersion "3\.9"/,
    ),
  ]);
  for (const id of ['first', 'second']) {
    expect(await readVersion(path.join(root, id, `${id}.lynx.bundle`))).toBe(
      '3.9',
    );
  }
});

it.each([
  { versions: ['3.9'], configured: '3.5', expected: '3.9' },
  { versions: ['3.7', '3.7'], configured: '3.9', expected: '3.7' },
  { versions: ['3.7', '3.9'], configured: '3.8', expected: '3.8' },
  { versions: ['3.7', '3.9'], configured: undefined, expected: '3.5' },
  { versions: [], configured: '3.8', expected: '3.8' },
  { versions: [], configured: undefined, expected: '3.5' },
])(
  'encodes $expected for XML entries $versions and configured target $configured',
  async ({ versions, configured, expected }) => {
    const root = await tempDir();
    const entry = {};
    for (const [index, version] of versions.entries()) {
      const file = path.join(root, `entry-${index}.lynxml`);
      await writeXml(file, version);
      entry[`entry-${index}`] = file;
    }
    if (versions.length === 0) {
      entry.main = path.join(root, 'main.js');
      await writeFile(entry.main, 'module.exports = {};');
    }
    const warnings = await build(defineExternalBundleRslibConfig({
      id: 'target',
      source: { entry },
      plugins: [pluginLynx()],
      performance: { buildCache: false },
      output: { distPath: { root } },
    }, { engineVersion: configured }));
    expect(await readVersion(path.join(root, 'target.lynx.bundle'))).toBe(
      expected,
    );
    const conflicts = warnings.filter(message =>
      message.includes('LynXML entries declare different engine versions')
    );
    if (new Set(versions).size > 1) {
      expect(conflicts).toEqual([
        expect.stringContaining(`(3.7, 3.9). Using "${expected}".`),
      ]);
    } else {
      expect(conflicts).toEqual([]);
    }
  },
);

it('reads the current XML target on cold, cached and updated web builds', async () => {
  rstest.stubEnv('EXPERIMENTAL_USE_WEB_BINARY_TEMPLATE', 'false');
  onTestFinished(() => rstest.unstubAllEnvs());
  const root = await tempDir();
  const file = path.join(root, 'card.lynxml');
  const out = path.join(root, 'dist');
  await writeXml(file, '3.9');
  const rslib = await createRslib({
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    config: defineExternalBundleRslibConfig({
      id: 'card',
      source: { entry: { card: file } },
      performance: { buildCache: { cacheDirectory: path.join(root, 'cache') } },
      plugins: [pluginLynx()],
      output: { distPath: { root: out } },
    }, { target: 'web', engineVersion: '3.5' }),
  });
  const readTarget = async () => {
    const result = await rslib.build();
    await result.close();
    const bundle = JSON.parse(
      await readFile(path.join(out, 'card.web.bundle'), 'utf8'),
    );
    return bundle.pageConfig.targetSdkVersion;
  };
  expect(await readTarget()).toBe('3.9');
  expect(await readTarget()).toBe('3.9');
  await writeXml(file, '3.7');
  expect(await readTarget()).toBe('3.7');
});
