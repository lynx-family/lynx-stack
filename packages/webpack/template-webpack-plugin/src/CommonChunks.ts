// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { createHash } from 'node:crypto';

import type { Asset, Chunk, Compilation, Compiler } from '@rspack/core';

import type { LazyBundleGraph } from './LazyBundleGraph.js';
import type { CustomSectionEntry } from './LynxTemplatePlugin.js';

// The native encoder and the template plugin may come from separate package
// copies. Share the policy through the compiler just like the template hooks.
type InlineTest = (name: string, size: number) => boolean;
const inlineKey: unique symbol = Symbol.for(
  '@lynx-js/template-webpack-plugin:native-inline',
);
type NativeCompiler = Compiler & { [inlineKey]?: InlineTest };

export function setNativeInlineTest(
  compiler: NativeCompiler,
  test: InlineTest,
): void {
  compiler[inlineKey] = test;
}

export function supportsCommonChunks(
  compiler: NativeCompiler,
  version: string,
): boolean {
  const [major = 0, minor = 0] = version.split('.').map(Number);
  return !!compiler[inlineKey]
    && compiler.options.output.chunkLoading === 'lynx'
    && !!compiler.options.optimization.splitChunks
    && (major > 3 || (major === 3 && minor >= 6));
}

// Use the same predicate during runtime generation and template encoding.
// Unnamed context imports with no lazy bundle keep Rspack's default loading.
export function isCommonChunk(
  runtime: Chunk,
  chunk: Chunk,
  graph: LazyBundleGraph,
): boolean {
  if (chunk.hasRuntime() || graph.getBundleName(runtime, chunk) !== undefined) {
    return false;
  }
  return chunk.canBeInitial() || chunk.groupsIterable.size > 1
    || [...chunk.groupsIterable].some(group =>
      group.chunks.some(other =>
        graph.getBundleName(runtime, other) !== undefined
      )
    );
}

interface CommonChunk {
  section: string;
  path: string;
  asset: Asset;
  mainThread: boolean;
}

export function collectCommonChunks(
  compilation: Compilation,
  runtimes: Chunk[],
  graph: LazyBundleGraph,
  enableBytecode: boolean,
): {
  sections: Record<string, CustomSectionEntry>;
  assets: Set<string>;
  external: CommonChunk[];
} {
  const chunks: Record<
    string,
    [section: string, path?: string, defer?: boolean]
  > = {};
  const initial: (number | string)[] = [];
  const dependencies: Record<string, (number | string)[]> = {};
  const sections: Record<string, CustomSectionEntry> = {};
  const assets = new Set<string>();
  const external: CommonChunk[] = [];
  const shouldInline = (compilation.compiler as NativeCompiler)[inlineKey]!;

  for (const runtime of runtimes) {
    const referenced = [...runtime.getAllReferencedChunks()];
    const startup = new Set(runtime.getAllInitialChunks());
    for (const chunk of referenced) {
      if (chunk.id == null || !isCommonChunk(runtime, chunk, graph)) continue;
      for (const file of chunk.files) {
        if (!file.endsWith('.js') || assets.has(file)) continue;
        const asset = compilation.getAsset(file)!;
        if (asset.info.hotModuleReplacement) continue;
        assets.add(file);
        const mainThread = asset.info['lynx:main-thread'] === true;
        const content = asset.source.source().toString();
        // loadScript caches the factory by section name across a LynxGroup,
        // including when an application reuses a stable bundle URL.
        const hash = createHash('sha256').update(content).digest('hex').slice(
          0,
          12,
        );
        const section = (mainThread ? 'main-thread.' : 'background.') + hash;
        if (chunk.canBeInitial() && shouldInline(file, asset.source.size())) {
          chunks[chunk.id] = [section];
          sections[section] = {
            ...(mainThread && enableBytecode
              ? { encoding: 'JsBytecode' as const }
              : {}),
            content,
          };
          compilation.updateAsset(file, asset.source, {
            ...asset.info,
            'lynx:tasm-section': ['customSections', section],
          });
        } else {
          const path = file.slice(0, -3) + '.bundle';
          if (mainThread && startup.has(chunk)) initial.push(chunk.id);
          // Preload async-only MTS dependencies without blocking the card.
          // Their consuming lazy page installs them when it is evaluated.
          const defer = mainThread && !chunk.canBeInitial()
            && [...chunk.groupsIterable].every(group =>
              group.chunks.some(other =>
                graph.getBundleName(runtime, other) !== undefined
              )
            );
          chunks[chunk.id] = defer ? [section, path, true] : [section, path];
          external.push({ section, path, asset, mainThread });
        }
      }
    }

    // A background-initiated lazy load can install the main-thread factory
    // directly via processEvalResult, bypassing that thread's import() calls.
    for (const chunk of referenced) {
      if (chunk.id == null || !graph.getBundleName(runtime, chunk)) continue;
      const ids = new Set<string | number>();
      for (const group of chunk.groupsIterable) {
        for (const dep of group.chunks) {
          if (dep.id != null && Object.hasOwn(chunks, dep.id)) ids.add(dep.id);
        }
      }
      if (ids.size > 0) dependencies[chunk.id] = [...ids];
    }
  }
  if (assets.size > 0) {
    sections['__lynxCommonChunks'] = {
      content: {
        chunks,
        dependencies,
        ...(initial.length > 1 ? { initial } : {}),
      },
    };
  }
  return { sections, assets, external };
}
