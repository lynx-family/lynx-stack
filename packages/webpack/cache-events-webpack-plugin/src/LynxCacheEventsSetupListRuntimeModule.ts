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

        // Engine dispatch takes precedence over the global entry once a render
        // listener exists. Cache one event (and flush once) for all its listeners.
        const engine = lynx.getEngine?.();
        let restoreEngine;
        let deliverEngine;
        if (engine) {
          const type = '__RenderPage';
          const add = engine.addEventListener;
          const remove = engine.removeEventListener;
          const ownAdd = Object.getOwnPropertyDescriptor(engine, 'addEventListener');
          const ownRemove = Object.getOwnPropertyDescriptor(engine, 'removeEventListener');
          const listeners = new Map();
          const dispatch = (recipients, event) => {
            let delivered = false;
            let hasError = false;
            let firstError;
            for (const registration of recipients) {
              if (!registration.active) continue;
              try {
                registration.listener(event);
                delivered = true;
              } catch (error) {
                if (!hasError) {
                  hasError = true;
                  firstError = error;
                }
              }
            }
            return { delivered, hasError, firstError };
          };
          const receive = event => {
            const recipients = Array.from(listeners.values());
            if (cache.loaded) {
              const result = dispatch(recipients, event);
              if (result.hasError) throw result.firstError;
              return;
            }
            cache.cachedActions.push({
              type: 'engineRenderPage',
              data: { deliver: () => dispatch(recipients, event) },
            });
          };
          deliverEngine = event => dispatch(Array.from(listeners.values()), event);
          engine.addEventListener = function(name, listener, ...options) {
            // Only intercept the two-argument Lynx ContextProxy contract.
            if (
              !restoreEngine ||
              name !== type ||
              typeof listener !== 'function' ||
              options[0] !== undefined
            ) {
              return add.call(this, name, listener, ...options);
            }
            if (!listeners.has(listener)) {
              if (!listeners.size) add.call(engine, type, receive);
              listeners.set(listener, { listener, active: true });
            }
          };
          engine.removeEventListener = function(name, listener, ...options) {
            const registration =
              name === type &&
              typeof listener === 'function' &&
              options[0] === undefined &&
              listeners.get(listener);
            if (!registration) return remove.call(this, name, listener, ...options);
            registration.active = false;
            listeners.delete(listener);
            if (!listeners.size) remove.call(engine, type, receive);
          };
          restoreEngine = () => {
            if (ownAdd) engine.addEventListener = add;
            else delete engine.addEventListener;
            if (ownRemove) engine.removeEventListener = remove;
            else delete engine.removeEventListener;
            if (listeners.size) {
              remove.call(engine, type, receive);
              for (const listener of listeners.keys()) add.call(engine, type, listener);
            }
            listeners.clear();
            deliverEngine = undefined;
            restoreEngine = undefined;
          };
        }

        return () => {
          Object.defineProperty(globalThis, 'renderPage', {
            configurable: true,
            writable: true,
            value: renderPage,
          });
          let hasError = false;
          let firstError;
          try {
            for (const action of cache.cachedActions) {
              let result;
              if (action.type === 'renderPage') {
                if (typeof globalThis.renderPage === 'function') {
                  result = { delivered: false, hasError: false, firstError: undefined };
                  try {
                    globalThis.renderPage(...action.data.args);
                    result.delivered = true;
                  } catch (error) {
                    result.hasError = true;
                    result.firstError = error;
                  }
                } else if (deliverEngine) {
                  result = deliverEngine({
                    type: '__RenderPage',
                    data: action.data.args,
                    origin: 'Engine',
                  });
                } else {
                  continue;
                }
              } else if (action.type === 'engineRenderPage') {
                result = action.data.deliver();
              } else {
                continue;
              }
              if (result.hasError && !hasError) {
                hasError = true;
                firstError = result.firstError;
              }
              if (!result.delivered) continue;
              // Async replay is outside native's implicit first-screen flush.
              if (typeof __FlushElementTree === 'function') __FlushElementTree();
            }
          } finally {
            restoreEngine?.();
          }
          if (hasError) throw firstError;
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
            if (descriptor && !descriptor.configurable) {
              // Locked slots cannot intercept assignments. Preserve the original
              // assignment-based shim where the host still allows replacement.
              if (descriptor.writable) {
                tt[methodName] = entry;
                restore.push(() => { if (tt[methodName] === entry) tt[methodName] = current; });
              }
              return;
            }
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
          `{
      name: 'globalThis',
      setup: () => {
        const g = globalThis;
        const methodsToMock = [
          'loadDynamicComponent',
        ];
        const methodsToOldFn = {};
        const methodsToMockFn = {};

        methodsToMock.forEach(methodName => {
          methodsToOldFn[methodName] = g[methodName] && g[methodName].bind(g);
          g[methodName] = methodsToMockFn[methodName] = (...args) => {
            if (${LynxRuntimeGlobals.lynxCacheEvents}.loaded) {
              return methodsToOldFn[methodName]
                && methodsToOldFn[methodName](...args);
            }

            ${LynxRuntimeGlobals.lynxCacheEvents}.cachedActions.push({
              type: 'globalThisMethod',
              data: {
                type: methodName,
                args,
              },
            });
          };
        });

        return () => {
          ${LynxRuntimeGlobals.lynxCacheEvents}.cachedActions.forEach(action => {
            if (action.type === 'globalThisMethod') {
              g[action.data.type](...action.data.args);
            }
          });
          // uninstall mocks so the closures over globalThis can be released
          methodsToMock.forEach(methodName => {
            if (g[methodName] === methodsToMockFn[methodName]) {
              g[methodName] = methodsToOldFn[methodName];
            }
          });
        }
      },
    }`,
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
