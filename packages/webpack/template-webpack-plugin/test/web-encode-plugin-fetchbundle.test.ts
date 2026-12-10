// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { SyncHook } from '@rspack/lite-tapable';
import { afterEach, beforeEach, describe, expect, test } from '@rstest/core';
import webpack from 'webpack';

import { LynxTemplatePlugin, WebEncodePlugin } from '../src/index.js';

function makeFakeCompiler(): webpack.Compiler {
  return {
    options: { mode: 'production' },
    hooks: {
      thisCompilation: new SyncHook(['compilation']),
    },
    webpack,
  } as unknown as webpack.Compiler;
}

function makeFakeCompilation(): webpack.Compilation {
  return {
    warnings: [],
    errors: [],
    chunks: [],
    outputOptions: {},
    hooks: {
      runtimeModule: new SyncHook(['runtimeModule']),
      processAssets: { tap: () => void 0 },
    },
    deleteAsset: () => void 0,
  } as unknown as webpack.Compilation;
}

describe('WebEncodePlugin: lepusCode-undefined safety (FetchBundle)', () => {
  // Force the JSON template path; the binary encoder requires more
  // structure than these synthetic encodeOptions provide.
  const originalBinary = process.env['EXPERIMENTAL_USE_WEB_BINARY_TEMPLATE'];
  void beforeEach(() => {
    process.env['EXPERIMENTAL_USE_WEB_BINARY_TEMPLATE'] = 'false';
  });
  void afterEach(() => {
    if (originalBinary === undefined) {
      delete process.env['EXPERIMENTAL_USE_WEB_BINARY_TEMPLATE'];
    } else {
      process.env['EXPERIMENTAL_USE_WEB_BINARY_TEMPLATE'] = originalBinary;
    }
  });

  test.each([false, true, 'true'] as const)(
    'encode hook maps sections for external-bundle mode %s',
    async isExternalBundle => {
      const compiler = makeFakeCompiler();
      const compilation = makeFakeCompilation();
      new WebEncodePlugin().apply(compiler);
      compiler.hooks.thisCompilation.call(compilation, {} as never);

      const hooks = LynxTemplatePlugin.getLynxTemplatePluginHooks(compilation);

      // Mirror the FetchBundle shape: lepusCode is moved into customSections,
      // so the EncodeOptions.lepusCode slot is undefined.
      const result = await hooks.encode.promise({
        encodeOptions: {
          manifest: { '/main.js': 'console.log(1)' },
          compilerOptions: { isExternalBundle },
          lepusCode: undefined,
          customSections: {
            'main-thread': { content: '/* mts */' },
            'background': { content: '/* bts */' },
            'CSS': { encoding: 'CSS', content: { ruleList: [] } },
            metadata: { content: { version: 1 } },
          },
          css: { cssMap: {} },
          cardType: 'react',
          appType: 'app',
          pageConfig: {},
        } as never,
      });

      expect(result).toBeDefined();
      expect(Buffer.isBuffer(result?.buffer)).toBe(true);
      const json = JSON.parse(result.buffer.toString()) as {
        manifest: Record<string, string>;
        lepusCode: Record<string, string>;
        styleInfo: Record<string, unknown>;
        customSections: Record<string, unknown>;
      };
      expect(json.manifest['/background']).toBe('/* bts */');
      expect(json.lepusCode['main-thread']).toBe(
        isExternalBundle ? undefined : '/* mts */',
      );
      expect(json.manifest['/main-thread']).toBe(
        isExternalBundle ? '/* mts */' : undefined,
      );
      expect(json.styleInfo).toHaveProperty('0');
      expect(json.customSections).toEqual({
        CSS: { encoding: 'CSS', content: { ruleList: [] } },
        metadata: { content: { version: 1 } },
      });
    },
  );

  test('legacy lepusCode-set path keeps the flattened shape', async () => {
    const compiler = makeFakeCompiler();
    const compilation = makeFakeCompilation();
    new WebEncodePlugin().apply(compiler);
    compiler.hooks.thisCompilation.call(compilation, {} as never);

    const hooks = LynxTemplatePlugin.getLynxTemplatePluginHooks(compilation);

    const result = await hooks.encode.promise({
      encodeOptions: {
        manifest: { '/main.js': 'console.log(1)' },
        compilerOptions: {},
        lepusCode: {
          root: 'main lepus source',
          lepusChunk: { worklet: 'worklet src' },
        },
        customSections: {},
        css: { cssMap: {} },
        cardType: 'react',
        appType: 'app',
        pageConfig: {},
      } as never,
    });

    const json = JSON.parse(result.buffer.toString()) as Record<
      string,
      unknown
    >;
    expect(json['lepusCode']).toEqual({
      worklet: 'worklet src',
      root: 'main lepus source',
    });
  });
});
