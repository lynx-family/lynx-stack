// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import * as path from 'node:path';

import type { Compiler } from '@rspack/core';

import {
  DEFINES_FOR_SNAPSHOT_BUILD_INFO,
  DEFINES_FOR_WORKLET_BUILD_INFO,
  collectDefines,
  renderDefinesModule,
  selectMissingDefines,
} from './Defines.js';
import { MAIN_THREAD_HMR } from './hmr/enabled.js';
import { LAYERS } from './layer.js';
import {
  boundaryKey,
  definesImportByBoundary,
} from './loaders/defines-import-by-boundary.js';
import {
  REACT_RUNTIME_REQUIREMENTS_BUILD_INFO,
} from './loaders/main-thread.js';
import type { ReactRuntimeRequirementsBuildInfo } from './loaders/main-thread.js';

export interface EntryPair {
  mainThread: string;
  background: string;
}

export function applyDefinesInjection(
  compiler: Compiler,
  entryPairs: EntryPair[],
  pluginName: string,
  runtimePkg?: string,
): void {
  const { EntryPlugin, experiments } = compiler.webpack;
  const virtualModules = new experiments.VirtualModulesPlugin({});
  const virtualModulesCache = new Map<string, string>();
  virtualModules.apply(compiler);

  compiler.hooks.afterCompile.tap(pluginName, (compilation) => {
    // Virtual defines modules live only in memory and are driven by finishMake.
    // Remove them from fileDependencies so watchers do not report missing-file
    // removals and trigger spurious rebuilds.
    for (const virtualPath of virtualModulesCache.keys()) {
      compilation.fileDependencies.delete(virtualPath);
    }
  });

  compiler.hooks.finishMake.tapPromise(
    pluginName,
    async (compilation) => {
      const { moduleGraph } = compilation;
      type Module = NonNullable<ReturnType<typeof moduleGraph.getModule>>;
      type ModuleWithMeta = Module & {
        resource?: string;
        layer?: string | null;
        modules?: Iterable<Module>;
      };
      const definesImports = definesImportByBoundary(compiler);
      const previousDefinesImports = new Map(definesImports);
      definesImports.clear();
      const modulesByResource = new Map<string, Module>();
      const previousBoundaryModules: Module[] = [];
      for (const module of compilation.modules) {
        const { resource, layer } = module as ModuleWithMeta;
        if (!resource) {
          continue;
        }
        modulesByResource.set(resource, module);
        if (previousDefinesImports.has(boundaryKey(layer, resource))) {
          previousBoundaryModules.push(module);
        }
      }
      const edgesCache = new Map<
        Module,
        { sync: Module[]; async: [string, Module][] }
      >();
      const getEdges = (module: Module) => {
        const cached = edgesCache.get(module);
        if (cached) {
          return cached;
        }
        const sync: Module[] = [];
        const async: [string, Module][] = [];
        for (const connection of moduleGraph.getOutgoingConnections(module)) {
          const next = connection.module;
          if (!next) {
            continue;
          }
          if (
            connection.dependency?.type?.startsWith('import()')
            && connection.dependency.type !== 'import() eager'
          ) {
            const resource = (next as ModuleWithMeta).resource;
            if (resource) {
              async.push([resource, next]);
            }
            continue;
          }
          sync.push(next);
        }
        const edges = { sync, async };
        edgesCache.set(module, edges);
        return edges;
      };
      const hasDefinesCache = new Map<Module, boolean>();
      const moduleHasDefines = (module: Module): boolean => {
        const cached = hasDefinesCache.get(module);
        if (cached !== undefined) {
          return cached;
        }
        const buildInfo = module.buildInfo;
        const snapshot: unknown = buildInfo?.[DEFINES_FOR_SNAPSHOT_BUILD_INFO];
        const worklet: unknown = buildInfo?.[DEFINES_FOR_WORKLET_BUILD_INFO];
        let result = (Array.isArray(snapshot) && snapshot.length > 0)
          || (Array.isArray(worklet) && worklet.length > 0);
        if (!result) {
          const nested = (module as ModuleWithMeta).modules;
          if (nested) {
            for (const child of nested) {
              if (moduleHasDefines(child)) {
                result = true;
                break;
              }
            }
          }
        }
        hasDefinesCache.set(module, result);
        return result;
      };
      const requirementsByRequest = new Map<
        string,
        ReactRuntimeRequirementsBuildInfo
      >();
      compilation.hooks.finishModules.tap(pluginName, modules => {
        // Rebuilding an async boundary does not finish its new dependencies.
        // Transfer compiler metadata only after all injected modules are built.
        for (const module of modules) {
          const resource = (module as ModuleWithMeta).resource;
          const requirements = resource && requirementsByRequest.get(resource);
          if (requirements) {
            module.buildInfo![REACT_RUNTIME_REQUIREMENTS_BUILD_INFO] =
              requirements;
          }
        }
      });

      const key = Symbol.for('@lynx-js/externals-loading:paired-libraries');
      const libraries =
        (compiler as Compiler & { [key]?: Map<string, string> })[key];
      const traverse = (roots: Module[]) => {
        const externals = new Map<string, string>();
        const visited = new Set<Module>();
        const defineModules: Module[] = [];
        const asyncBoundaries = new Map<string, Module>();
        const queue = [...roots];
        while (queue.length > 0) {
          const module = queue.pop()!;
          if (visited.has(module)) {
            continue;
          }
          visited.add(module);
          // A cached boundary can still point to the previous build's injected
          // imports. Only dependencies from the original graph count as present.
          const resource = (module as ModuleWithMeta).resource;
          if (resource && virtualModulesCache.has(resource)) {
            continue;
          }
          if (libraries && module instanceof compiler.webpack.ExternalModule) {
            const library = libraries.get(module.userRequest);
            if (library) {
              externals.set(library, module.userRequest);
            }
          }
          if (moduleHasDefines(module)) {
            defineModules.push(module);
          }
          const { sync, async } = getEdges(module);
          for (const [resource, next] of async) {
            asyncBoundaries.set(resource, next);
          }
          for (const next of sync) {
            if (!visited.has(next)) {
              queue.push(next);
            }
          }
        }
        return {
          defines: {
            snapshot: collectDefines(
              defineModules,
              DEFINES_FOR_SNAPSHOT_BUILD_INFO,
              (module) => module.identifier(),
            ),
            worklet: collectDefines(
              defineModules,
              DEFINES_FOR_WORKLET_BUILD_INFO,
              (module) => module.identifier(),
            ),
          },
          asyncBoundaries,
          externals,
        };
      };

      const rebuildModule = (module: Module) =>
        new Promise<void>((resolve, reject) => {
          compilation.rebuildModule(
            module,
            (err) => err ? reject(err) : resolve(),
          );
        });

      const entryRoots = (entryName: string) => {
        const entry = compilation.entries.get(entryName);
        if (!entry) {
          throw new Error(
            `No entry named ${
              JSON.stringify(entryName)
            } to collect the definitions from.`,
          );
        }
        return [...entry.dependencies, ...entry.includeDependencies]
          .flatMap((dependency) => {
            const module = moduleGraph.getModule(dependency);
            return module ? [module] : [];
          });
      };

      interface DefineIds {
        snapshot: Set<string>;
        worklet: Set<string>;
      }
      interface Scope {
        background: ReturnType<typeof traverse>;
        mainThread: ReturnType<typeof traverse>;
        local: DefineIds;
        present: DefineIds;
        request: string;
        inject: (request: string) => Promise<void>;
      }
      const scopes = new Map<string, Scope>();
      const pending = new Set<Scope>();
      const scheduleScope = (
        backgroundRoots: Module[],
        mainThreadRoots: Module[],
        inherited: DefineIds,
        request: string,
        inject: (request: string) => Promise<void>,
      ): void => {
        const existing = scopes.get(request);
        if (existing) {
          for (const kind of ['snapshot', 'worklet'] as const) {
            for (const id of existing.present[kind]) {
              if (!inherited[kind].has(id) && !existing.local[kind].has(id)) {
                existing.present[kind].delete(id);
                pending.add(existing);
              }
            }
          }
          return;
        }
        const background = traverse(backgroundRoots);
        const mainThread = traverse(mainThreadRoots);
        const local = {
          snapshot: new Set(mainThread.defines.snapshot.map(({ id }) => id)),
          worklet: new Set(mainThread.defines.worklet.map(({ id }) => id)),
        };
        const present = {
          snapshot: new Set([...inherited.snapshot, ...local.snapshot]),
          worklet: new Set([...inherited.worklet, ...local.worklet]),
        };
        const scope = {
          background,
          mainThread,
          local,
          present,
          request,
          inject,
        };
        scopes.set(request, scope);
        pending.add(scope);
      };

      const keepEmpty = Boolean(
        (compiler as unknown as Record<symbol, unknown>)[MAIN_THREAD_HMR],
      );
      const emitScope = async (
        { background, mainThread, present, request, inject }: Scope,
      ): Promise<void> => {
        // External snapshots live in the producer's main-thread section. Import
        // it in the same scope as the background use, without pulling lazy
        // dependencies into the entry or reordering existing imports.
        const imports: string[] = [];
        for (const [library, source] of background.externals) {
          if (!mainThread.externals.has(library)) {
            imports.push(`import ${JSON.stringify(source)};\n`);
          }
        }
        const missingSnapshot = selectMissingDefines(
          background.defines.snapshot,
          present.snapshot,
        );
        const missingWorklet = selectMissingDefines(
          background.defines.worklet,
          present.worklet,
        );
        const unmergeable = missingWorklet.filter(
          (define) => define.unmergeable,
        );
        if (unmergeable.length > 0) {
          throw new Error(
            `The main thread lacks the worklet definition(s) ${
              unmergeable.map(({ id }) => id).join(', ')
            } and they cannot be merged: they close over shared-runtime imports. Make the owning module reachable from the main thread, or avoid closing over a shared import inside the worklet.`,
          );
        }
        if (
          keepEmpty || imports.length > 0 || missingSnapshot.length > 0
          || missingWorklet.length > 0
        ) {
          const previousModule = modulesByResource.get(request);
          const content =
            renderDefinesModule(missingSnapshot, missingWorklet, runtimePkg)
            + imports.join('')
            + (keepEmpty ? '\nif (module.hot) module.hot.accept();' : '');
          if (virtualModulesCache.get(request) !== content) {
            virtualModules.writeModule(request, content);
            virtualModulesCache.set(request, content);
          }
          // Updating the virtual file does not invalidate a module already
          // reused by this compilation. Rebuild it before reusing its imports.
          if (previousModule) {
            await rebuildModule(previousModule);
          }
          await inject(request);
          requirementsByRequest.set(request, {
            mainThreadProgrammability: missingWorklet.some(
              define => define.runtimeRequirements!.mainThreadProgrammability,
            ),
          });
        }
      };

      for (const { mainThread, background } of entryPairs) {
        scheduleScope(
          entryRoots(background),
          entryRoots(mainThread),
          { snapshot: new Set(), worklet: new Set() },
          path.join(
            compiler.context,
            `__lynx-react-defines.${mainThread}.js`,
          ),
          async (request) => {
            const addEntry = (entryRequest: string) =>
              new Promise<void>((resolve, reject) => {
                compilation.addEntry(
                  compiler.context,
                  EntryPlugin.createDependency(entryRequest),
                  { name: mainThread, layer: LAYERS.MAIN_THREAD },
                  (err) => err ? reject(err) : resolve(),
                );
              });
            const originalRequests = compilation.entries.get(mainThread)!
              .dependencies.flatMap((dependency) =>
                typeof dependency.request === 'string'
                  ? [dependency.request]
                  : []
              );
            await addEntry(request);
            for (const originalRequest of originalRequests) {
              await addEntry(originalRequest);
            }
          },
        );
      }
      for (const scope of pending) {
        pending.delete(scope);
        for (const [resource, background] of scope.background.asyncBoundaries) {
          const mainThread = scope.mainThread.asyncBoundaries.get(resource);
          if (!mainThread) {
            continue;
          }
          const { layer } = mainThread as ModuleWithMeta;
          scheduleScope(
            [background],
            [mainThread],
            scope.present,
            `${resource}.__lynx-react-defines.js`,
            async (request) => {
              definesImports.set(boundaryKey(layer, resource), request);
              await rebuildModule(mainThread);
            },
          );
        }
      }
      for (const scope of scopes.values()) {
        await emitScope(scope);
      }
      // A background boundary can lose its last definition or disappear
      // entirely while its main-thread module remains cached and reachable.
      // Rebuild every former owner that no longer needs a synthetic import.
      await Promise.all(previousBoundaryModules.flatMap(module => {
        const { resource, layer } = module as ModuleWithMeta;
        const key = boundaryKey(layer, resource!);
        return definesImports.has(key) ? [] : [rebuildModule(module)];
      }));
    },
  );
}
