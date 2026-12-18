// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { rspack } from '@rspack/core';
import type { Configuration, Stats } from '@rspack/core';
import { afterEach, expect, rs, test } from '@rstest/core';

const encodeAsync = rs.hoisted(() =>
  rs.fn(async () => ({
    buffer: Buffer.from('encoded'),
    lepus_debug: '',
  }))
);

rs.mock('@lynx-js/tasm', () => ({ encodeAsync }));

const context = dirname(fileURLToPath(import.meta.url));

function runWebpack(config: Configuration): Promise<Stats> {
  const compiler = rspack(config);
  return new Promise((resolve, reject) => {
    compiler.run((err, stats) => {
      if (err) return reject(err);
      if (!stats) return reject(new Error('webpack returned empty stats'));
      resolve(stats);
      compiler.close(() => void 0);
    });
  });
}

afterEach(() => {
  rs.restoreAllMocks();
  rs.unstubAllEnvs();
});

test.each(
  [
    ['rspeedy:template', true],
    ['rspeedy:*', true],
    ['rspeedy', false],
    ['*', false],
    ['other', false],
  ] as const,
)('passes DEBUG=%s as trace=%s to TASM', async (debug, trace) => {
  rs.stubEnv('DEBUG', debug);
  rs.spyOn(console, 'log').mockImplementation(() => void 0);
  const { encode } = await import('../src/encode.js');
  await encode({});
  expect(encodeAsync).toHaveBeenLastCalledWith({}, trace);
});

test('imports the plugin and encodes multiple entries without JS workers', async () => {
  const onWorker = rs.fn();
  process.on('worker', onWorker);
  try {
    const { LynxEncodePlugin, LynxTemplatePlugin } = await import(
      '../src/index.js'
    );
    encodeAsync.mockClear();
    const stats = await runWebpack({
      context,
      mode: 'development',
      devtool: false,
      output: { iife: false, filename: '[name].js' },
      entry: {
        a: './fixtures/basic.tsx',
        b: './fixtures/basic.tsx',
      },
      plugins: [new LynxTemplatePlugin(), new LynxEncodePlugin()],
    });

    expect([...stats.compilation.errors]).toEqual([]);
    expect(stats.compilation.getAsset('a.js')).toBeDefined();
    expect(stats.compilation.getAsset('b.js')).toBeDefined();
    expect(encodeAsync).toHaveBeenCalledTimes(2);
    expect(onWorker).not.toHaveBeenCalled();
  } finally {
    process.off('worker', onWorker);
  }
});
