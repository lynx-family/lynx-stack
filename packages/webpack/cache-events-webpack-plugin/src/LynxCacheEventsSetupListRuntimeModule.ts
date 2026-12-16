// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { RuntimeModule } from '@rspack/core';

import { RuntimeGlobals as LynxRuntimeGlobals } from '@lynx-js/webpack-runtime-globals';

import type { LynxCacheEventsPluginOptions } from './LynxCacheEventsPlugin.js';

type LynxCacheEventsSetupListRuntimeModule = new(
  setupListTransformer: NonNullable<
    LynxCacheEventsPluginOptions['setupListTransformer']
  >,
  isMainThread?: boolean,
  preload?: boolean,
) => RuntimeModule;

export function createLynxCacheEventsSetupListRuntimeModule(
  webpack: typeof import('@rspack/core').rspack,
): LynxCacheEventsSetupListRuntimeModule {
  return class LynxCacheEventsSetupListRuntimeModule
    extends webpack.RuntimeModule
  {
    constructor(
      public setupListTransformer: NonNullable<
        LynxCacheEventsPluginOptions['setupListTransformer']
      >,
      public isMainThread = false,
      private preload = false,
    ) {
      super(
        'webpack/runtime/lynx cache events setup list',
        webpack.RuntimeModule.STAGE_NORMAL,
      );
    }

    override generate(): string {
      const { Template } = this.compilation!.compiler.webpack;

      // Main thread: native calls `renderPage` before ReactLynx loads; cache
      // it and replay against the real one from `onLoaded`.
      const setupList = this.isMainThread
        ? [
          `{
      name: 'renderPage',
      setup: () => {
        const cache = ${LynxRuntimeGlobals.lynxCacheEvents};
        let renderPage = globalThis.renderPage;
        const mockRenderPage = (...args) => {
          if (cache.loaded) {
            return renderPage && renderPage(...args);
          }
          cache.cachedActions.push({
            type: 'renderPage',
            data: { args },
          });
        };
        Object.defineProperty(globalThis, 'renderPage', {
          configurable: true,
          get: () => mockRenderPage,
          set: value => { renderPage = value; },
        });

${
            this.preload
              ? `        let updateGlobalProps = globalThis.updateGlobalProps;
        const update = (...args) => {
          if (cache.loaded) return updateGlobalProps?.(...args);
          cache.cachedActions.push({ type: 'updateGlobalProps', data: { args } });
        };
        Object.defineProperty(globalThis, 'updateGlobalProps', {
          configurable: true,
          get: () => update,
          set: value => { updateGlobalProps = value; },
        });
`
              : ''
          }        // Engine dispatch takes precedence over the global entry once a render
        // listener exists. Cache one event (and flush once) for all its listeners.
        const engine = lynx.getEngine?.();
        let restoreEngine;
        let listeners;
        if (engine) {
          const type = '__RenderPage';
          const add = engine.addEventListener;
          const remove = engine.removeEventListener;
          const ownAdd = Object.getOwnPropertyDescriptor(engine, 'addEventListener');
          const ownRemove = Object.getOwnPropertyDescriptor(engine, 'removeEventListener');
          listeners = new Set();
          const receive = event => {
            if (cache.loaded) {
              for (const listener of listeners) listener(event);
            } else {
              cache.cachedActions.push({ type: 'engineRenderPage', data: { event } });
            }
          };
          engine.addEventListener = function(name, listener) {
            if (!restoreEngine || name !== type) return add.apply(this, arguments);
            if (!listeners.size) add.call(engine, type, receive);
            listeners.add(listener);
          };
          engine.removeEventListener = function(name, listener) {
            if (name !== type || !listeners.delete(listener)) return remove.apply(this, arguments);
            if (!listeners.size) remove.call(engine, type, receive);
          };
          restoreEngine = () => {
            if (ownAdd) engine.addEventListener = add;
            else delete engine.addEventListener;
            if (ownRemove) engine.removeEventListener = remove;
            else delete engine.removeEventListener;
            if (listeners.size) {
              remove.call(engine, type, receive);
              for (const listener of listeners) add.call(engine, type, listener);
            }
            listeners.clear();
            restoreEngine = undefined;
          };
        }

        return () => {
          Object.defineProperty(globalThis, 'renderPage', {
            configurable: true,
            writable: true,
            value: renderPage,
          });
${
            this.preload
              ? `          Object.defineProperty(globalThis, 'updateGlobalProps', {
            configurable: true, writable: true, value: updateGlobalProps,
          });
`
              : ''
          }          try {
            for (const action of cache.cachedActions) {
${
            this.preload
              ? `              if (action.type === 'updateGlobalProps') {
                updateGlobalProps?.(...action.data.args);
                continue;
              }
`
              : ''
          }              if (action.type === 'renderPage') {
                if (typeof globalThis.renderPage === 'function') {
                  globalThis.renderPage(...action.data.args);
                } else if (listeners?.size) {
                  const event = {
                    type: '__RenderPage',
                    data: action.data.args,
                    origin: 'Engine',
                  };
                  for (const listener of listeners) listener(event);
                } else {
                  continue;
                }
              } else if (action.type === 'engineRenderPage' && listeners?.size) {
                for (const listener of listeners) listener(action.data.event);
              } else {
                continue;
              }
              // Async replay is outside native's implicit first-screen flush.
              if (typeof __FlushElementTree === 'function') __FlushElementTree();
            }
          } finally {
            restoreEngine?.();
          }
        }
      },
    }`,
          `{
      name: 'processData',
      setup: () => {
        // Passthrough shim (return consumed synchronously, can't be deferred);
        // ReactLynx overwrites it once loaded.
        globalThis.processData = globalThis.processData || ((data) => data);
        return () => {};
      },
    }`,
        ]
        : [
          `(() => {
      // A wrapper may retain the previous method before installing itself.
      // Once loaded, that reference must call its own predecessor without
      // retaining setup()'s restore list or sibling slot closures.
      const createGate = (cache, tt, methodName, fn) => (...args) => {
        if (cache.loaded) return fn?.apply(tt, args);
        cache.cachedActions.push({ type: 'ttMethod', data: { type: methodName, args } });
      };
      return {
        name: 'ttMethod',
        setup: () => {
          const tt = lynx.getApp();
          const methodsToMock = [
            'OnLifecycleEvent',
            'publishEvent',
            'publicComponentEvent',
            'callDestroyLifetimeFun',
            'updateGlobalProps',
            'updateCardData',
            'onAppReload',
            'processCardConfig',
          ];
          const cache = ${LynxRuntimeGlobals.lynxCacheEvents};
          const restore = [];
          methodsToMock.forEach(methodName => {
            const descriptor = Object.getOwnPropertyDescriptor(tt, methodName);
            let current = tt[methodName];
            let entry = createGate(cache, tt, methodName, current);
            let assigned = false;
            Object.defineProperty(tt, methodName, {
              configurable: true,
              enumerable: descriptor?.enumerable ?? true,
              get: () => entry,
              set: fn => {
                assigned = true;
                current = fn;
                entry = createGate(cache, tt, methodName, fn);
              },
            });
            restore.push(() => {
              if (descriptor) Object.defineProperty(tt, methodName, descriptor);
              else delete tt[methodName];
              if (assigned) tt[methodName] = current;
            });
          });

          return () => {
            while (restore.length) restore.shift()();
            for (const action of cache.cachedActions) {
              if (action.type === 'ttMethod') tt[action.data.type]?.(...action.data.args);
            }
          };
        },
      };
    })()`,
          `{
      name: 'performanceEvent',
      setup: () => {
          const tt = lynx.getApp();
          const lynxPerformanceListenerKeys = {
            onPerformance: 'lynx.performance.onPerformanceEvent',
            onSetup: 'lynx.performance.timing.onSetup',
            onUpdate: 'lynx.performance.timing.onUpdate',
          };
          const emitter = tt.GlobalEventEmitter;
          let cleanupTasks = [];
          if (emitter) {
            Object.keys(lynxPerformanceListenerKeys).forEach(key => {
            const listenerKey = lynxPerformanceListenerKeys[key];
            const listener = (...args) => {
              ${LynxRuntimeGlobals.lynxCacheEvents}.cachedActions.push({
                type: 'performanceEvent',
                data: {
                  type: key,
                  args,
                },
              });
            };
            emitter.addListener(listenerKey, listener);
            cleanupTasks.push(() => {
              emitter.removeListener(listenerKey, listener);
            });
          });
        }
        
        return () => {
          // cleanup listeners
          while (cleanupTasks.length > 0) {
            cleanupTasks.shift()();
          }
          // replay ${LynxRuntimeGlobals.lynxCacheEvents}.cachedActions
          ${LynxRuntimeGlobals.lynxCacheEvents}.cachedActions.forEach(action => {
            if (action.type === 'performanceEvent') {
              const listenerKey = lynxPerformanceListenerKeys[action.data.type];
              if (listenerKey && emitter) {
                emitter.emit(listenerKey, action.data.args);
              }
            }
          });
        }
      }
    }`,
          `(() => {
      // Keep the callback wrapper outside setup() and indirect through a
      // clearable ref so a long-lived pending QueryComponent request never
      // retains setup()'s closures after startup settles.
      const wrapQueryCallback = (cache, flushRef, source, callback) =>
        function(...args) {
          if (!cache.loaded && flushRef.flush) {
            const result = args[0];
            const schema = result && result.detail && result.detail.schema;
            let ret;
            try {
              flushRef.flush(source, schema);
            } finally {
              ret = callback.apply(this, args);
            }
            return ret;
          }
          return callback.apply(this, args);
        };
      return {
        name: 'globalThis',
        setup: () => {
          const g = globalThis;
          const cache = ${LynxRuntimeGlobals.lynxCacheEvents};
          const methodsToMock = [
            'loadDynamicComponent',
          ];
          const methodsToOldFn = {};
          const methodsToMockFn = {};

          methodsToMock.forEach(methodName => {
            methodsToOldFn[methodName] = g[methodName] && g[methodName].bind(g);
            g[methodName] = methodsToMockFn[methodName] = (...args) => {
              if (cache.loaded) {
                return methodsToOldFn[methodName]
                  && methodsToOldFn[methodName](...args);
              }

              cache.cachedActions.push({
                type: 'globalThisMethod',
                data: {
                  type: methodName,
                  args,
                },
              });
            };
          });

          // Pair with loadDynamicComponent caching: if BTS itself initiates a
          // QueryComponent before startup settles (for example during initial
          // render or a top-level await component import) and native resolves
          // before onLoaded(), flush any buffered loadDynamicComponent call for
          // that component right before invoking the callback so exports are
          // populated without blocking startup on onLoaded().
          const flushRef = {
            flush: (source, schema) => {
              const actions = cache.cachedActions;
              if (!actions || !actions.length) {
                return;
              }
              const toRun = [];
              for (let i = 0; i < actions.length;) {
                const action = actions[i];
                const url = action
                  && action.type === 'globalThisMethod'
                  && action.data
                  && action.data.type === 'loadDynamicComponent'
                  ? action.data.args[1]
                  : undefined;
                if (
                  url !== undefined
                  && (url === source || (schema && url === schema))
                ) {
                  toRun.push(action.data.args);
                  actions.splice(i, 1);
                } else {
                  i++;
                }
              }
              if (!toRun.length) {
                return;
              }
              const fn =
                g.loadDynamicComponent === methodsToMockFn.loadDynamicComponent
                  ? methodsToOldFn.loadDynamicComponent
                  : g.loadDynamicComponent;
              if (typeof fn === 'function') {
                for (const args of toRun) {
                  fn(...args);
                }
              }
            },
          };

          let queryTarget;
          let origQueryComponent;
          let mockQueryComponent;
          if (typeof lynx !== 'undefined' && lynx) {
            if (typeof lynx.QueryComponent === 'function') {
              queryTarget = lynx;
            } else if (typeof lynx.getNativeLynx === 'function') {
              const nativeLynx = lynx.getNativeLynx();
              if (
                nativeLynx && typeof nativeLynx.QueryComponent === 'function'
              ) {
                queryTarget = nativeLynx;
              }
            }
          }
          if (queryTarget) {
            const target = queryTarget;
            const original = target.QueryComponent;
            const wrapped = function(source, callback) {
              if (cache.loaded || typeof callback !== 'function') {
                return original.apply(this || target, arguments);
              }
              const nextArgs = Array.prototype.slice.call(arguments);
              nextArgs[1] = wrapQueryCallback(cache, flushRef, source, callback);
              return original.apply(this || target, nextArgs);
            };
            try {
              target.QueryComponent = wrapped;
              origQueryComponent = original;
              mockQueryComponent = wrapped;
            } catch {
              queryTarget = undefined;
            }
          }

          return () => {
            // Uninstall mocks and release flushRef before replaying so
            // replayed calls observe real globals and closures can be GC'd.
            flushRef.flush = undefined;
            methodsToMock.forEach(methodName => {
              if (g[methodName] === methodsToMockFn[methodName]) {
                g[methodName] = methodsToOldFn[methodName];
              }
            });
            if (
              queryTarget && queryTarget.QueryComponent === mockQueryComponent
            ) {
              queryTarget.QueryComponent = origQueryComponent;
            }

            try {
              cache.cachedActions.forEach(action => {
                if (action.type === 'globalThisMethod') {
                  const fn = g[action.data.type];
                  if (typeof fn === 'function') {
                    fn(...action.data.args);
                  }
                }
              });
            } finally {
              queryTarget = undefined;
              origQueryComponent = undefined;
              mockQueryComponent = undefined;
            }
          };
        },
      };
    })()`,
        ];

      return `// lynx cache events setup list
${
        this.isMainThread
          ? `// Establish compatibility globals before async entry dependencies run.
globalThis.SystemInfo = lynx.SystemInfo ?? {};
if (!('NativeModules' in globalThis)) {
  globalThis.NativeModules = undefined;
}
`
          : ''
      }${LynxRuntimeGlobals.lynxCacheEvents} = {};
${LynxRuntimeGlobals.lynxCacheEventsSetupList} = ${
        Template.asString(
          '['
            + this.setupListTransformer(setupList, {
              isMainThread: this.isMainThread,
            }).join(',') + ']',
        )
      };

`;
    }
  };
}
