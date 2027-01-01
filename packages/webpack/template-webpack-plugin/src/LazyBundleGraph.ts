// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { createHash } from 'node:crypto';
import path from 'node:path';

import type { Chunk, ChunkGroup, Compilation } from '@rspack/core';
import groupBy from 'object.groupby';

interface AsyncChunkLayout {
  name: string;
  layer: string;
}

/**
 * One view of the async chunk groups for a compilation. Runtime URLs and
 * template contents use ownership, while intermediate paths follow group order.
 */
export class LazyBundleGraph {
  readonly bundles: Map<string, ChunkGroup[]> = new Map();
  readonly #reachable = new WeakMap<Chunk, Set<ChunkGroup>>();
  readonly #owners = new Map<string | number, Set<string>>();
  readonly #layouts = new Map<string | number, AsyncChunkLayout>();

  constructor(
    compilation: Compilation,
    asyncChunkName: (name: string) => string,
    splitCommonChunks = false,
  ) {
    const { groupResources, importTargets } = collectChunkGroupResources(
      compilation,
      splitCommonChunks,
    );
    const context = compilation.compiler.context;
    const candidates = groupBy(
      // A statically imported module goes to the initial chunk, leaving its
      // async chunk empty; `RemoveEmptyChunksPlugin` drops that chunk but
      // keeps the group, which would otherwise emit an empty lazy bundle.
      compilation.chunkGroups.filter(cg =>
        !cg.isInitial() && cg.chunks.length > 0 && groupResources.has(cg)
      ),
      cg => {
        // A `webpackChunkName` is user-provided (the react transform no longer
        // injects one) — group by it, after the `asyncChunkName` hook. Unnamed
        // chunk groups are grouped by the resolved modules of their dynamic
        // imports so that the same file imported via different paths (relative
        // or alias) produces a single lazy bundle.
        // See https://github.com/lynx-family/lynx-stack/issues/455
        if (cg.name !== null && cg.name !== undefined) {
          // import(/* webpackChunkName: 'a' */ './PageA.js') uses the hook's
          // name for both thread layers. Named context imports do too, even
          // when they have no resolved resource path.
          return asyncChunkName(cg.name);
        }
        return resourcesToLazyBundleName(groupResources.get(cg)!, context);
      },
    );

    // import('./PageA.js') and import('@/PageA.js') can create different
    // groups but resolve to the same file. Their resource keys match, so
    // sharing a chunk between these groups still counts as one owner.
    const resourceKeys = new Map(
      [...groupResources]
        .filter(([, paths]) => paths.length > 0)
        .map(([group, paths]) => [group, JSON.stringify(paths)]),
    );

    const preferred = new Map<string | number, string>();
    for (const [name, chunkGroups] of Object.entries(candidates)) {
      // import(`./x/${y}`) has no single resolved resource, so its unnamed
      // context group gets name ''. Leave it without a lazy bundle owner:
      // filename generation and runtime loading then use their defaults.
      // A named context group already went through asyncChunkName above
      // and, like a named ordinary import, can own a lazy bundle.
      if (name === '') {
        continue;
      }
      const groups = new Set(chunkGroups);
      const resources = new Set(
        chunkGroups.map(group => resourceKeys.get(group))
          .filter(key => key !== undefined),
      );
      // import('./PageA.js')                          => derived: true
      //   name is inferred from the file, e.g. 'src_PageA.js'.
      // import(/* webpackChunkName: 'a' */ './PageA.js') => derived: false
      //   name comes from the explicit chunk group name 'a'.
      const derived = chunkGroups.every(group => group.name == null);

      for (
        const chunk of new Set(chunkGroups.flatMap(group => group.chunks))
      ) {
        if (chunk.id == null) {
          continue;
        }
        // When checking PageA:
        //   chunk used by [PageA background]              => owned: true
        //   chunk used by [PageA, alias resolving to PageA] => owned: true
        //   shared chunk used by [PageA, PageB]            => owned: false
        //   chunk used by [initial entry, PageA]           => owned: false
        const owned = [...chunk.groupsIterable].every(group => {
          // A forced split may have just one consumer. Only the import
          // target gets the lazy bundle's single JS slot for this layer.
          const targets = importTargets.get(group);
          if (targets && !targets.has(chunk)) return false;
          return groups.has(group)
            || (!group.isInitial() && resources.has(resourceKeys.get(group)!));
        });
        // For an owned chunk, preserve the existing naming priority:
        //   no owner yet + explicit name 'a'       => record 'a'
        //   owner 'a' + derived 'src_PageA.js'     => replace with 'src_PageA.js'
        //   owner 'src_PageA.js' + explicit 'a'    => keep 'src_PageA.js'
        //   owner 'a' + another explicit name 'b' => keep the first name 'a'
        if (owned && (derived || !preferred.has(chunk.id))) {
          preferred.set(chunk.id, name);
        }
      }
    }

    // Reserve user-provided names even when their groups are visited later.
    const reserved = new Set(Object.keys(candidates));
    for (const [name, groups] of Object.entries(candidates)) {
      const layers = new Map<Chunk, string | undefined>();
      for (const chunk of new Set(groups.flatMap(group => group.chunks))) {
        if (chunk.id == null || !preferred.has(chunk.id)) continue;
        const layer = getLayer(compilation, chunk);
        if (preferred.get(chunk.id) === name) layers.set(chunk, layer);
        // A named import and an unnamed import can share a chunk. Layout
        // follows the last group even when the runtime prefers the derived URL.
        if (layer) this.#layouts.set(chunk.id, { name, layer });
      }

      // The encoder accepts one owned script per layer. Keep named imports
      // and bundles that already satisfy that constraint unchanged.
      const conflict = new Set(layers.values()).size < layers.size;
      const variants = conflict && groups.some(group => group.name == null)
        ? groupByChunks(name, groups, layers, context, reserved)
        : undefined;
      for (const [filename, members] of variants ?? [[name, groups] as const]) {
        this.bundles.set(filename, members);
        for (const chunk of members.flatMap(group => group.chunks)) {
          if (!layers.has(chunk)) continue;
          const id = chunk.id!;
          const owners = this.#owners.get(id) ?? new Set<string>();
          owners.add(filename);
          this.#owners.set(id, owners);
          const layer = layers.get(chunk);
          if (variants && layer) {
            this.#layouts.set(id, { name: filename, layer });
          }
        }
      }
    }
  }

  owns(filename: string, chunk: Chunk): boolean {
    return chunk.id != null
      && this.#owners.get(chunk.id)?.has(filename) === true;
  }

  // A shared main-thread chunk may be encoded alongside different background
  // chunks. Pick the pair reached by this runtime's own dynamic import.
  getBundleName(runtime: Chunk, chunk: Chunk): string | undefined {
    const names = this.#owners.get(chunk.id!);
    if (!names) return undefined;
    if (names.size === 1) return names.values().next().value;

    let reachable = this.#reachable.get(runtime);
    if (!reachable) {
      reachable = new Set(runtime.groupsIterable);
      for (const group of reachable) {
        for (const child of group.childrenIterable) reachable.add(child);
      }
      this.#reachable.set(runtime, reachable);
    }
    for (const name of names) {
      for (const group of this.bundles.get(name)!) {
        if (reachable.has(group) && group.chunks.includes(chunk)) return name;
      }
    }
    // A named import can reach this exact chunk through an equivalent group
    // outside the derived variants. Each owner already embeds its script.
    return names.values().next().value;
  }

  getChunkLayout(chunkId: string | number): AsyncChunkLayout | undefined {
    return this.#layouts.get(chunkId);
  }
}

function getLayer(compilation: Compilation, chunk: Chunk): string | undefined {
  for (const module of compilation.chunkGraph.getChunkModulesIterable(chunk)) {
    if (module.layer) return String(module.layer);
  }
  return undefined;
}

/** Pair the layers of each importer, then share one template per distinct chunk set. */
function groupByChunks(
  name: string,
  groups: ChunkGroup[],
  owned: ReadonlyMap<Chunk, string | undefined>,
  context: string,
  reserved: Set<string>,
): Map<string, ChunkGroup[]> | undefined {
  const byImporter = groupBy(groups, group => {
    // Keep the explicitly named groups together if a derived name matches.
    if (group.name != null) return 'named';
    return JSON.stringify(
      group.origins.map(({ module, request }) => {
        // Rspack makes loader and resource paths relative without rewriting
        // queries. Remove only the layer prefix so the two threads pair.
        if (!module) return request;
        const importer = module.libIdent({ context }) ?? module.identifier();
        const prefix = `(${module.layer})/`;
        const unlayered = module.layer && importer.startsWith(prefix)
          ? importer.slice(prefix.length)
          : importer;
        // A single importer can request both './page?one' and './page?two'.
        return [unlayered.replace(/^\.\//, ''), request];
      }).sort(),
    );
  });
  // A rule can change the importer's type between thread layers. Only use
  // types to disambiguate requests that collide within the same layer.
  for (const [key, members] of Object.entries(byImporter)) {
    if (key === 'named' || members.length < 2) continue;
    const byLayer = groupBy(
      members.flatMap(group => group.origins),
      origin => origin.module?.layer ?? '',
    );
    const ambiguous = Object.values(byLayer).some(origins =>
      new Set(origins.map(origin => origin.module?.type)).size > 1
    );
    if (!ambiguous) continue;
    const byType = groupBy(
      members,
      group =>
        JSON.stringify(group.origins.map(origin => origin.module?.type).sort()),
    );
    delete byImporter[key];
    for (const [type, typed] of Object.entries(byType)) {
      byImporter[JSON.stringify([key, type])] = typed;
    }
  }
  const variants = Object.values(groupBy(Object.keys(byImporter), importer => {
    const chunks = byImporter[importer]!.flatMap(group => group.chunks);
    const ids = chunks.filter(chunk => owned.has(chunk)).map(chunk => chunk.id);
    return JSON.stringify([...new Set(ids)].sort());
  }));
  if (variants.length < 2) return undefined;

  const result = new Map<string, ChunkGroup[]>();
  for (const importers of variants) {
    const members = importers.flatMap(key => byImporter[key]!);
    if (importers.includes('named')) {
      result.set(name, members);
      continue;
    }
    const digest = createHash('sha256').update(
      JSON.stringify([name, ...importers.sort()]),
    ).digest('hex').slice(0, 8);
    let filename: string;
    let attempt = 0;
    do {
      const suffix = attempt === 0 ? `-${digest}` : `-${digest}-${attempt}`;
      filename = name.slice(0, LAZY_BUNDLE_NAME_LIMIT - suffix.length) + suffix;
      attempt++;
    } while (reserved.has(filename));
    reserved.add(filename);
    result.set(filename, members);
  }
  return result;
}

/**
 * Collect the resolved module paths of the dynamic imports that create each
 * chunk group, by traversing the `AsyncDependenciesBlock`s of all modules.
 */
function collectChunkGroupResources(
  compilation: Compilation,
  splitCommonChunks: boolean,
) {
  const { chunkGraph, moduleGraph } = compilation;
  const resources = new Map<ChunkGroup, Set<string>>();
  const importTargets = new Map<ChunkGroup, Set<Chunk>>();

  for (const module of compilation.modules) {
    for (const block of module.blocks) {
      const chunkGroup = chunkGraph.getBlockChunkGroup(block);
      if (!chunkGroup) {
        continue;
      }
      // Record import groups even when context imports have no resource path.
      let chunkGroupResources = resources.get(chunkGroup);
      if (!chunkGroupResources) {
        chunkGroupResources = new Set();
        resources.set(chunkGroup, chunkGroupResources);
      }
      for (const dependency of block.dependencies) {
        if (splitCommonChunks && chunkGroup.chunks.length > 1) {
          // getModule follows concatenation to the emitted module, while
          // getResolvedModule below preserves the original resource path.
          const target = moduleGraph.getModule(dependency);
          if (target) {
            for (const chunk of chunkGraph.getModuleChunks(target)) {
              if (!chunkGroup.chunks.includes(chunk)) continue;
              let targets = importTargets.get(chunkGroup);
              if (!targets) importTargets.set(chunkGroup, targets = new Set());
              targets.add(chunk);
            }
          }
        }
        // `nameForCondition()` is the resource path of a `NormalModule`. It is
        // `undefined` for `ContextModule`(e.g. `import(`./locales/${lang}`)`),
        // which keeps context imports on the default chunk loading.
        const resource = moduleGraph.getResolvedModule(dependency)
          ?.nameForCondition();
        if (!resource) {
          continue;
        }
        chunkGroupResources.add(resource);
      }
    }
  }

  const groupResources = new Map(
    Array.from(
      resources,
      ([chunkGroup, chunkGroupResources]) => [
        chunkGroup,
        Array.from(chunkGroupResources).sort(),
      ],
    ),
  );
  return { groupResources, importTargets };
}

const LAZY_BUNDLE_NAME_LIMIT = 100;

function shortenLazyBundleName(name: string): string {
  const digest = createHash('sha256').update(name).digest('hex').slice(0, 16);
  const budget = LAZY_BUNDLE_NAME_LIMIT - digest.length - 1;
  const segments = name.split('/');
  let tail = segments.at(-1)!;
  for (let index = segments.length - 2; index >= 0; index--) {
    const longerTail = `${segments[index]!}/${tail}`;
    if (longerTail.length > budget) {
      break;
    }
    tail = longerTail;
  }
  return `${tail.replace(/\//g, '_')}-${digest}`;
}

/**
 * Derive a lazy bundle name from the resolved module paths. The name is
 * relative to the compiler context with `..` segments replaced, so the
 * bundle never escapes the `lazy-bundle/` output directory.
 */
export function resourcesToLazyBundleName(
  resources: string[],
  context: string,
): string {
  const name = resources
    .map(resource =>
      path.relative(context, resource)
        .split(path.sep)
        .map(segment => segment === '..' ? '__' : segment)
        .join('/')
    )
    .join('_');

  return name.length > LAZY_BUNDLE_NAME_LIMIT
    ? shortenLazyBundleName(name)
    : name.replace(/\//g, '_');
}
