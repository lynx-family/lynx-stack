// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { GlobalEventEmitter } from '@lynx-js/types';

import { fetchIslandBundle } from './bundle.js';
import { getIslandEventEmitter, islandEventName } from './emit-island-event.js';
import { loadInlineIsland } from './inline.js';

/** A JSON value that can travel in an Island event. @public */
export type IslandEventValue =
  | string
  | number
  | boolean
  | null
  | readonly IslandEventValue[]
  | { readonly [key: string]: IslandEventValue };

/** A named notification from one Island instance. Producers must keep all event fields JSON-serializable. @public */
export interface IslandEvent {
  /** The business action reported by the producer. */
  readonly type: string;
}

const initializedBundles = new Map<string, Set<string>>();
const runtimeToken = Math.random().toString(36).slice(2, 10);
let nextInstanceId = 0;

type EventResponder = (this: void, result?: unknown) => void;
type EventListener = (event: unknown, callback?: EventResponder) => void;
type Subscribe = (instanceId: string, listener: EventListener) => () => void;
let eventRouters: WeakMap<GlobalEventEmitter, Subscribe> | undefined;

function createEventRouter(emitter: GlobalEventEmitter): Subscribe {
  const listenersById = new Map<string, Set<EventListener>>();
  const dispatch = (
    instanceId: unknown,
    event: unknown,
    callback?: unknown,
  ): void => {
    if (typeof instanceId !== 'string') return;
    const listeners = listenersById.get(instanceId);
    if (!listeners) return;
    const reply = typeof callback === 'function'
      ? (callback as EventResponder)
      : undefined;
    for (const listener of [...listeners]) {
      if (!listeners.has(listener)) continue;
      if (reply) {
        listener(event, reply);
      } else {
        listener(event);
      }
    }
  };
  emitter.addListener(islandEventName, dispatch);
  let detachPending = false;
  return (instanceId, listener) => {
    let listeners = listenersById.get(instanceId);
    if (!listeners) {
      listeners = new Set();
      listenersById.set(instanceId, listeners);
    }
    listeners.add(listener);
    return () => {
      if (!listeners.delete(listener) || listeners.size > 0) return;
      listenersById.delete(instanceId);
      if (listenersById.size > 0 || detachPending) return;
      detachPending = true;
      void Promise.resolve().then(() => {
        detachPending = false;
        if (listenersById.size > 0) return;
        emitter.removeListener(islandEventName, dispatch);
        eventRouters?.delete(emitter);
      });
    };
  };
}

/**
 * Allocate an opaque event ID on the background thread for one Island mount.
 * Keep the ID across prop updates and allocate a new one when replacing the mount.
 * @public
 */
export function allocateIslandInstanceId(): string {
  'background only';
  return `island:${runtimeToken}:${++nextInstanceId}`;
}

/**
 * Register a background-thread event listener for one mounted island instance.
 * Host adapters call this with the mount's `instanceId` and invoke the returned
 * cleanup function when the entry changes or the mount unmounts. An empty ID registers no listener.
 * When the producer supplies a reply callback, the listener receives it as its optional
 * second argument; calls after cleanup are ignored.
 * @public
 */
export function registerIslandEventListener<
  Event extends IslandEvent = IslandEvent,
>(
  instanceId: string,
  listener: (
    event: Event,
    callback?: (this: void, result?: unknown) => void,
  ) => void,
): () => void {
  'background only';
  const emitter = instanceId && getIslandEventEmitter();
  if (!emitter) return () => undefined;
  eventRouters ??= new WeakMap();
  let subscribe = eventRouters.get(emitter);
  if (!subscribe) {
    subscribe = createEventRouter(emitter);
    eventRouters.set(emitter, subscribe);
  }
  let active = true;
  const unsubscribe = subscribe(instanceId, (event, callback) => {
    if (!active) return;
    if (callback) {
      const guarded: EventResponder = (...args: [result?: unknown]) => {
        if (!active) return;
        if (args.length === 0) {
          callback();
        } else {
          callback(args[0]);
        }
      };
      listener(event as Event, guarded);
    } else {
      listener(event as Event);
    }
  });
  return () => {
    active = false;
    unsubscribe();
  };
}

/**
 * Initialize the logical entry on the background thread and resolve with its bundle name.
 * Concurrent callers share the bundle fetch. Each entry runs once per resolved bundle.
 * The runtime caches download failures by URL.
 * An undefined URL or `'default'` evaluates a resource registered with this runtime
 * without fetching.
 * @public
 */
export function initializeIslandBackground(
  url: string | undefined,
  name: string,
): Promise<string>;
/**
 * Initialize the background entry if the caller still needs it after the shared download.
 * @param isActive - Checked when the bundle is available, before evaluating the entry.
 * @returns The resolved bundle name, or `undefined` if the caller is inactive.
 * @public
 */
export function initializeIslandBackground(
  url: string | undefined,
  name: string,
  isActive: () => boolean,
): Promise<string | undefined>;
export async function initializeIslandBackground(
  url: string | undefined,
  name: string,
  isActive?: () => boolean,
): Promise<string | undefined> {
  'background only';
  const bundleName = await new Promise<string>((resolve, reject) => {
    fetchIslandBundle(url ?? 'default', { resolve, reject });
  });
  if (isActive && !isActive()) return undefined;
  if (bundleName === 'default') {
    loadInlineIsland(name);
    return bundleName;
  }

  let initialized = initializedBundles.get(bundleName);
  if (!initialized) {
    initialized = new Set();
    initializedBundles.set(bundleName, initialized);
  }
  if (!initialized.has(name)) {
    const host = lynx as typeof lynx & {
      getCustomSectionSync?(
        key: string,
        url: string,
      ): Record<string, string> | undefined;
    };
    // Web bundles keep their logical names. Web's sync getter reads the host page.
    const platform: string | undefined = typeof SystemInfo === 'undefined'
      ? undefined
      : SystemInfo.platform;
    const sections = platform === 'web'
      ? undefined
      : host.getCustomSectionSync?.('__sectionMap', bundleName);
    const section =
      sections && Object.prototype.hasOwnProperty.call(sections, name)
        ? sections[name]!
        : name;
    lynx.loadScript(section, { bundleName });
    initialized.add(name);
  }
  return bundleName;
}
