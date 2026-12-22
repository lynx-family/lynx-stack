// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type {
  LynxSystemInfo,
  MTSFlushContext,
  MTSFlushOptions,
  MTSReloadOptions,
  MTSRenderOptions,
  MTSUpdateOptions,
  Unsubscribe,
} from '@lynx-js/lynx-runtime/mts';
import { getSystemInfo } from '@lynx-js/lynx-runtime/mts';
import type { ElementRef } from '@lynx-js/type-element-api';

/** Main-thread bindings for one mounted island. @public */
export interface IslandInstanceOptions {
  /** Root for queries within this island. */
  readonly root: ElementRef;
  /** ID of the host page that owns the island. */
  readonly pageId: number;
  /**
   * Submit changes through the host, including scheduled flushes.
   * @defaultValue Submit directly through the page's Element PAPI.
   */
  readonly flushElementTree?: (options?: Readonly<MTSFlushOptions>) => void;
}

/** A main-thread runtime bound to one island's render root and lifetime. @public */
export interface IslandInstance {
  /** Read a copy of the input from the last render or reload. */
  getInitData<T = Record<string, unknown>>(): T;
  /** Read the most recent host properties. */
  getGlobalProps<T = Record<string, unknown>>(): Readonly<T>;
  /** Subscribe to first-screen data before the host calls `renderPage`. */
  onRenderPage<T = Record<string, unknown>>(
    listener: (data: Readonly<T>, options: Readonly<MTSRenderOptions>) => void,
  ): Unsubscribe;
  /** Subscribe to patches and data replacements. */
  onUpdateData<T = Record<string, unknown>>(
    listener: (data: Readonly<T>, options: Readonly<MTSUpdateOptions>) => void,
  ): Unsubscribe;
  /** Subscribe to template reloads. */
  onReload<T = Record<string, unknown>>(
    listener: (data: Readonly<T>, options: Readonly<MTSReloadOptions>) => void,
  ): Unsubscribe;
  /** Subscribe to host property updates. */
  onGlobalPropsChanged<T = Record<string, unknown>>(
    listener: (props: Readonly<T>, options?: Readonly<MTSFlushContext>) => void,
  ): Unsubscribe;
  /** Run cleanup when the owner calls `destroy`. */
  onDestroy(listener: () => void): Unsubscribe;
  /** Check whether teardown has started. */
  isDestroyed(): boolean;
  /** Submit changes with the original host update options. */
  flushElementTree(options?: Readonly<MTSFlushOptions>): void;
  /** Coalesce local flush requests into the next frame. */
  requestNextFlush(): void;
  /** Deliver first-screen input after the document has subscribed. */
  renderPage(data?: Record<string, unknown>, options?: MTSRenderOptions): void;
  /** Deliver a patch, replacement, or reload using the normal page options. */
  updatePage(data?: Record<string, unknown>, options?: MTSReloadOptions): void;
  /** Forward host GlobalProps changes to this instance. */
  updateGlobalProps(
    props: Record<string, unknown>,
    options?: MTSFlushContext,
  ): void;
  /** Cancel pending work and run this instance's cleanup once. */
  destroy(): void;
  /** Read the island root and owning page ID while mounted. */
  getRenderContext(): { readonly root: ElementRef; readonly pageId: number };
  /** Read the shared host environment. */
  getSystemInfo(): Readonly<LynxSystemInfo>;
}

/**
 * Create an independent runtime for a mounted subtree without taking over the host page.
 * Forward initial props to `renderPage`, subsequent props to `updatePage` and cleanup to `destroy`.
 * Updates replace props by default. Pass explicit options to forward a patch or reload.
 *
 * @example
 * ```ts
 * import { createInstance } from '@lynx-js/islands';
 *
 * const instance = createInstance({ root, pageId });
 * instance.onRenderPage(() => console.log(instance.getRenderContext().root));
 * instance.renderPage({ count: 0 });
 * instance.updatePage({ count: 1 });
 * instance.destroy();
 * ```
 * @public
 */
export function createInstance(
  { root, pageId, flushElementTree: submit = submitFlush }:
    IslandInstanceOptions,
): IslandInstance {
  let destroyed = false;
  let initial: Record<string, unknown> = {};
  let globalProps = globalThis.lynx?.__globalProps ?? {};
  let pending: Unsubscribe | undefined;

  function assertAlive(): void {
    if (destroyed) throw new Error('[islands] instance destroyed');
  }

  function listeners<Args extends unknown[]>() {
    type Listener = (...args: Args) => void;
    const registrations = new Map<Listener, Unsubscribe>();
    return {
      subscribe(this: void, callback: unknown): Unsubscribe {
        assertAlive();
        const listener = callback as Listener;
        const existing = registrations.get(listener);
        if (existing) return existing;
        const remove = (): void => {
          if (registrations.get(listener) === remove) {
            registrations.delete(listener);
          }
        };
        registrations.set(listener, remove);
        return remove;
      },
      dispatch(invoke: (listener: Listener) => void): void {
        // Additions wait for the next dispatch, cancellations take effect now.
        for (const [listener, registration] of [...registrations]) {
          if (registrations.get(listener) === registration) invoke(listener);
        }
      },
      clear: () => registrations.clear(),
    };
  }

  type Data = Record<string, unknown>;
  const render = listeners<[Data, MTSRenderOptions]>();
  const update = listeners<[Data, MTSUpdateOptions]>();
  const reload = listeners<[Data, MTSReloadOptions]>();
  const props = listeners<[Data, MTSFlushContext?]>();
  const cleanup = listeners<[]>();

  return {
    getSystemInfo,
    getRenderContext() {
      assertAlive();
      return { root, pageId };
    },
    getInitData: <T>() => copyInput(initial) as T,
    getGlobalProps: <T>() => globalProps as Readonly<T>,
    isDestroyed: () => destroyed,
    onRenderPage: render.subscribe,
    onUpdateData: update.subscribe,
    onReload: reload.subscribe,
    onGlobalPropsChanged: props.subscribe,
    onDestroy: cleanup.subscribe,
    renderPage(data, options) {
      if (destroyed) return;
      data ??= {};
      options ??= {};
      initial = copyInput(data);
      render.dispatch(fn => fn(data, options));
    },
    updatePage(data, options = { resetPageData: true }) {
      if (destroyed) return;
      data ??= {};
      options ??= {};
      if (options.reloadTemplate) {
        pending = undefined;
        initial = copyInput(data);
        reload.dispatch(fn => fn(data, options));
      } else {
        update.dispatch(fn => fn(data, options));
      }
    },
    updateGlobalProps(data, options) {
      if (destroyed) return;
      globalProps = data;
      props.dispatch(fn => fn(data, options));
    },
    flushElementTree(options) {
      assertAlive();
      if (options === undefined) submit();
      else submit(options);
    },
    requestNextFlush() {
      assertAlive();
      if (pending) return;
      const cancel = (): void => globalThis.cancelAnimationFrame?.(id);
      const id = requestAnimationFrame(() => {
        if (pending !== cancel) return;
        pending = undefined;
        submit();
      });
      pending = cancel;
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      const cancel = pending;
      pending = undefined;
      render.clear();
      update.clear();
      reload.clear();
      props.clear();
      let failure: { error: unknown } | undefined;
      function run(fn: () => void): void {
        try {
          fn();
        } catch (error) {
          failure ??= { error };
        }
      }
      if (cancel) run(cancel);
      cleanup.dispatch(run);
      cleanup.clear();
      if (failure) throw failure.error;
    },
  };
}

// The page runtime's flush initializes page bindings. A subtree must not
// install those hooks on behalf of its host.
function submitFlush(options?: Readonly<MTSFlushOptions>): void {
  if (options === undefined) return __FlushElementTree();
  const raw = options as
    & Parameters<typeof __FlushElementTree>[1]
    & MTSFlushOptions;
  __FlushElementTree(
    undefined,
    raw.timingFlag !== undefined && raw.__lynx_timing_flag === undefined
      ? { ...raw, __lynx_timing_flag: raw.timingFlag }
      : raw,
  );
}

// Detach plain data at both ownership boundaries, preserving opaque handles.
function copyInput<T>(value: T): T {
  if (Array.isArray(value)) {
    return (value as unknown[]).map(item => copyInput(item)) as T;
  }
  if (!value || typeof value !== 'object') return value;
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== null && prototype !== Object.prototype) return value;
  const copy = Object.create(prototype) as Record<string, unknown>;
  for (const key of Object.keys(value)) {
    Object.defineProperty(copy, key, {
      value: copyInput((value as Record<string, unknown>)[key]),
      writable: true,
      enumerable: true,
      configurable: true,
    });
  }
  return copy as T;
}
