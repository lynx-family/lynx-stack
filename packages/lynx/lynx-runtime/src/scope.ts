// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/** Host-driven, isolated runtime scopes. @packageDocumentation */
import { bindScope } from './bts/runtime.js';
import {
  createBTSPageScope,
  getOwnBTSScope,
  resolveBTSOwnerLynx,
  resolveOptionalHostApp,
  scopeOnDestroy,
} from './bts/scope.js';
import type * as BTS from './bts.js';
import type {
  HostBTSApp,
  HostContextProxy,
  HostGlobalScope,
  HostLynxObject,
  HostMessageEvent,
} from './common/host-types.js';
import {
  NATIVE_EVENT_UPDATE_GLOBAL_PROPS,
  subscribeListener,
} from './common/protocol.js';
import type {
  BTSUpdateOptions,
  MTSFlushContext,
  MTSRenderOptions,
  MTSUpdateOptions,
  Unsubscribe,
} from './common/types.js';
import * as data from './mts/data.js';
import { hostFlushElementTree, hostRequestNextFlush } from './mts/flush.js';
import {
  getMTSHostState,
  hostOnDestroy,
  initMTSHostState,
} from './mts/host.js';
import {
  getSystemInfo,
  hostCreatePipeline,
  hostMarkTiming,
  hostOnMessage,
  hostSendMessage,
} from './mts/services.js';
import type * as MTS from './mts.js';

export type {
  HostContextProxy,
  HostMessageEvent,
} from './common/host-types.js';

declare const lynx: HostLynxObject | undefined;

function deferToHost(): void {
  // The host submits after all scopes finish drawing.
}

/** Services shared with a single runtime instance. @public */
export interface ScopeOptions {
  /** Peer message transport. @defaultValue The host's native context. */
  context?: HostContextProxy | undefined;
}

/** Controls for one isolated main-thread runtime. @public */
export interface MainThreadScope {
  /** Standard main-thread API for scripts running in this scope. */
  readonly runtime: typeof MTS;
  /**
   * Let the host submit synchronous work, including nested updates.
   * Both flush methods resume normal behavior when the callback returns or throws.
   * @example
   * ```ts
   * scope.runHostUpdate(() => scope.update(props, { resetPageData: true }));
   * ```
   */
  runHostUpdate(draw: () => void): void;
  /** Process initial data and dispatch the first render. */
  render(data: Record<string, unknown>, options?: MTSRenderOptions): void;
  /** Process and deliver a data update. */
  update(data: Record<string, unknown>, options?: MTSUpdateOptions): void;
  /** Replace GlobalProps and notify this scope's listeners. */
  updateGlobalProps(
    props: Record<string, unknown>,
    options?: MTSFlushContext,
  ): void;
  /** Release this scope's listeners and pending flush once. */
  destroy(): void;
}

/**
 * Create an isolated main-thread runtime with local lifecycle slots.
 * Native GlobalProps changes are forwarded until the host destroys this scope.
 * @public
 */
export function createMainThreadScope(
  { context }: ScopeOptions = {},
): MainThreadScope {
  const page = globalThis as unknown as HostGlobalScope;
  // Use local lifecycle slots. Only the page subscribes to native render and destroy.
  const host: HostGlobalScope = {
    lynx: {
      __globalProps: page.lynx?.__globalProps,
      get performance() {
        return page.lynx?.performance;
      },
      getJSContext: () => context ?? page.lynx?.getJSContext?.(),
    },
    get __FlushElementTree() {
      return page.__FlushElementTree;
    },
    requestAnimationFrame: cb => page.requestAnimationFrame!(cb),
    cancelAnimationFrame: id => page.cancelAnimationFrame?.(id),
  };
  let destroy!: () => void;
  const state = initMTSHostState(host, teardown => {
    destroy = teardown;
  });
  const parent = getMTSHostState(page);

  // The outermost update owns submission until synchronous work finishes.
  let onFlush: (() => void) | undefined;
  function runHostUpdate(draw: () => void, submit: () => void): void {
    if (onFlush) return draw();
    onFlush = submit;
    try {
      draw();
    } finally {
      onFlush = undefined;
    }
  }

  const runtime: typeof MTS = {
    getInitData: () => data.hostGetInitData(host),
    getGlobalProps: () => data.hostGetGlobalProps(host),
    onRenderPage: listener => data.hostOnRenderPage(host, listener),
    onUpdateData: listener => data.hostOnUpdateData(host, listener),
    onReload: listener => data.hostOnReload(host, listener),
    onGlobalPropsChanged: listener =>
      data.hostOnGlobalPropsChanged(host, listener),
    setDataProcessor: processor => data.hostSetDataProcessor(host, processor),
    setPageDataGetter: getter => data.hostSetPageDataGetter(host, getter),
    flushElementTree(options) {
      if (onFlush && !state.destroyed) return onFlush();
      hostFlushElementTree(host, options);
    },
    requestNextFlush() {
      if (onFlush && !state.destroyed) return onFlush();
      hostRequestNextFlush(host);
    },
    isDestroyed: () => state.destroyed,
    onDestroy: listener => hostOnDestroy(host, listener),
    getSystemInfo,
    createPipeline: options => hostCreatePipeline(host, options),
    markTiming: (pipeline, key) => hostMarkTiming(host, pipeline, key),
    sendMessage: (type: string, payload?: unknown) =>
      hostSendMessage(host, type, payload),
    onMessage: (type, listener) => hostOnMessage(host, type, listener),
  };

  function updateGlobalProps(
    props: Record<string, unknown>,
    flushContext?: MTSFlushContext,
  ): void {
    if (state.destroyed) return;
    host.lynx!.__globalProps = props;
    host.updateGlobalProps!(props, flushContext);
  }

  function requestPropsFlush(): void {
    if (
      parent?.scopeGlobalPropsListeners
      && parent.globalPropsListeners.size > 0
    ) {
      return;
    }
    requestSharedFlush(page, state);
  }

  function forwardProps(props: Record<string, unknown>): void {
    runHostUpdate(() => updateGlobalProps(props), requestPropsFlush);
  }

  if (parent?.scopeGlobalPropsListeners) {
    runtime.onDestroy(
      subscribeListener(parent.scopeGlobalPropsListeners, forwardProps),
    );
  } else {
    // Do not initialize page slots just to observe an older or foreign host.
    const engine = page.lynx?.getEngine?.();
    if (engine) {
      const onProps = (
        { data: [props = {}] }: HostMessageEvent<[Record<string, unknown>]>,
      ) => forwardProps(props);
      engine.addEventListener(NATIVE_EVENT_UPDATE_GLOBAL_PROPS, onProps);
      runtime.onDestroy(() =>
        engine.removeEventListener(NATIVE_EVENT_UPDATE_GLOBAL_PROPS, onProps)
      );
    }
  }
  return {
    runtime,
    runHostUpdate: draw => runHostUpdate(draw, deferToHost),
    render(input, renderOptions) {
      if (state.destroyed) return;
      host.renderPage!(
        host.processData!(
          input,
          renderOptions?.processorName,
        ) as Record<string, unknown>,
        renderOptions,
      );
    },
    update(input, updateOptions) {
      if (state.destroyed) return;
      host.updatePage!(
        host.processData!(
          input,
          updateOptions?.processorName,
        ) as Record<string, unknown>,
        updateOptions,
      );
    },
    updateGlobalProps,
    destroy,
  };
}

// Bundles on the same page share one fallback submission. A legacy page
// may already have flushed before the engine notifies its scopes.
const pendingPropsFlush = Symbol.for(
  '@lynx-js/lynx-runtime/mts:pendingPropsFlush',
);
interface FlushOwner {
  readonly destroyed: boolean;
}

function requestSharedFlush(
  page: HostGlobalScope & { [pendingPropsFlush]?: Set<FlushOwner> },
  owner: FlushOwner,
): void {
  const pending = page[pendingPropsFlush] ??= new Set();
  if (pending.size === 0) {
    void Promise.resolve().then(() => {
      delete page[pendingPropsFlush];
      if (getMTSHostState(page)?.destroyed) return;
      for (const scope of pending) {
        if (!scope.destroyed) {
          page.__FlushElementTree!();
          return;
        }
      }
    });
  }
  pending.add(owner);
}

/** Initial data and message transport for a background scope. @public */
export interface BackgroundThreadScopeOptions extends ScopeOptions {
  /** Initial data copied when the scope is created. @defaultValue An empty record. */
  initData?: Record<string, unknown> | undefined;
}

/** Controls for one isolated background runtime. @public */
export interface BackgroundThreadScope {
  /** Standard background API whose bindPage always resolves this scope. */
  readonly runtime: typeof BTS;
  /** Deliver a data update with the supplied reset and processor options. */
  update(data: Record<string, unknown>, options?: BTSUpdateOptions): void;
  /** Replace GlobalProps and notify this scope's listeners. */
  updateGlobalProps(props: Record<string, unknown>): void;
  /** Release this scope's subscriptions and lifecycle callbacks once. */
  destroy(): void;
}

/**
 * Create an independent background runtime without taking ownership of the
 * current App's event handlers or lifecycle slots.
 * @public
 */
export function createBackgroundThreadScope(
  { initData, context }: BackgroundThreadScopeOptions = {},
): BackgroundThreadScope {
  const host = globalThis as unknown as HostGlobalScope;
  const lexicalLynx = typeof lynx === 'undefined' ? undefined : lynx;
  const hostApp = resolveOptionalHostApp(host, lexicalLynx);
  const owner = resolveBTSOwnerLynx(hostApp, host, lexicalLynx);
  const app: HostBTSApp = {
    _params: { initData },
    lynx: {
      get SystemInfo() {
        return owner?.SystemInfo;
      },
      get performance() {
        return owner?.performance;
      },
      __globalProps: owner?.__globalProps,
      getJSModule: name => owner?.getJSModule?.(name),
      getCoreContext: () => context ?? owner?.getCoreContext?.(),
    },
  };
  const scope = createBTSPageScope(app, host, undefined, true);
  return {
    runtime: { bindPage: () => bindScope(scope) },
    update(input, options) {
      app.updateCardData?.(input, {
        type: options?.resetPageData ? 1 : 0,
        processorName: options?.processorName,
      });
    },
    updateGlobalProps: props => app.updateGlobalProps!(props),
    destroy: app.callDestroyLifetimeFun!,
  };
}

/**
 * Observe teardown of an already bound background page without binding it.
 * Returns undefined when the host has no bound page.
 * @public
 */
export function onBackgroundPageDestroy(
  listener: () => void,
): Unsubscribe | undefined {
  const host = globalThis as unknown as HostGlobalScope;
  const app = resolveOptionalHostApp(
    host,
    typeof lynx === 'undefined' ? undefined : lynx,
  );
  const parent = app && getOwnBTSScope(app);
  return parent && scopeOnDestroy(parent, listener);
}
