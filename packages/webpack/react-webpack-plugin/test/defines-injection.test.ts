// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { rspack } from '@rspack/core';
import type { Compiler, EntryDescription } from '@rspack/core';
import { expect, it } from '@rstest/core';

import { applyDefinesInjection } from '../src/DefinesInjection.js';
import { MAIN_THREAD_HMR } from '../src/hmr/enabled.js';
import { LAYERS } from '../src/layer.js';

it.each(['empty.js', 'lazy-importer.js'])(
  'serializes writes and rebuilds shared async boundaries once with %s',
  async fixture => {
    const context = path.dirname(fileURLToPath(import.meta.url));
    const outputPath = await fs.mkdtemp(path.join(tmpdir(), 'defines-serial-'));
    const entryPairs = [
      { mainThread: 'a__main-thread', background: 'a' },
      { mainThread: 'b__main-thread', background: 'b' },
    ];
    const entry: Record<string, EntryDescription> = {};
    for (const pair of entryPairs) {
      entry[pair.mainThread] = {
        import: `./fixtures/${fixture}`,
        layer: LAYERS.MAIN_THREAD,
      };
      entry[pair.background] = {
        import: `./fixtures/${fixture}`,
        layer: LAYERS.BACKGROUND,
      };
    }
    let pendingWrites = 0;
    let maxPendingWrites = 0;
    let entryWrites = 0;
    let rebuilds = 0;
    const overlappingReads: string[] = [];
    const compiler = rspack({
      context,
      mode: 'none',
      entry,
      resolve: {
        alias: {
          '@lynx-js/react/internal$': path.join(
            context,
            'fixtures/internal-stub.js',
          ),
        },
      },
      output: { path: outputPath, filename: '[name].js' },
      plugins: [(compiler: Compiler) => {
        // HMR injects a definition module even when an entry has no definitions.
        (compiler as unknown as Record<symbol, unknown>)[MAIN_THREAD_HMR] =
          true;
        applyDefinesInjection(
          compiler,
          entryPairs,
          'serial-defines-test',
        );
        compiler.hooks.thisCompilation.tap(
          'serial-defines-test',
          compilation => {
            const addEntry = compilation.addEntry.bind(compilation);
            compilation.addEntry = (context, dependency, options, callback) => {
              entryWrites++;
              pendingWrites++;
              maxPendingWrites = Math.max(maxPendingWrites, pendingWrites);
              addEntry(context, dependency, options, (...args) => {
                pendingWrites--;
                callback(...args);
              });
            };
            const rebuildModule = compilation.rebuildModule.bind(compilation);
            compilation.rebuildModule = (module, callback) => {
              rebuilds++;
              pendingWrites++;
              maxPendingWrites = Math.max(maxPendingWrites, pendingWrites);
              rebuildModule(module, (...args) => {
                pendingWrites--;
                callback(...args);
              });
            };
            const graph = compilation.moduleGraph;
            const getModule = graph.getModule.bind(graph);
            graph.getModule = dependency => {
              if (pendingWrites > 0) overlappingReads.push('getModule');
              return getModule(dependency);
            };
            const getOutgoingConnections = graph.getOutgoingConnections.bind(
              graph,
            );
            graph.getOutgoingConnections = module => {
              if (pendingWrites > 0) {
                overlappingReads.push('getOutgoingConnections');
              }
              return getOutgoingConnections(module);
            };
          },
        );
      }],
    });
    try {
      await new Promise<void>((resolve, reject) => {
        compiler.run((error, stats) => {
          if (error || stats?.hasErrors()) {
            reject(
              error ?? new Error(stats!.toString({ all: false, errors: true })),
            );
          } else {
            resolve();
          }
        });
      });
      expect(entryWrites).toBe(4);
      expect(rebuilds).toBe(fixture === 'lazy-importer.js' ? 1 : 0);
      expect(pendingWrites).toBe(0);
      expect(overlappingReads).toEqual([]);
      expect(maxPendingWrites).toBe(1);
    } finally {
      await new Promise<void>((resolve, reject) =>
        compiler.close(error => error ? reject(error) : resolve())
      );
      await fs.rm(outputPath, { recursive: true, force: true });
    }
  },
);
