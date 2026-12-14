// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  runOnBackground,
  runOnMainThread,
  useMainThreadRef,
  useRef,
} from '@lynx-js/react';
import type { ElementRef } from '@lynx-js/type-element-api';
import type { MainThread, ViewProps } from '@lynx-js/types';

import type { IslandEvent } from '../background.js';
import { mountIsland } from '../main.js' with { runtime: 'shared' };
import type { IslandRenderer } from '../main.js';
import type { IslandEventDispatchResult, IslandResource } from './useIsland.js';

interface MountedIsland<Props> {
  url: string;
  name: string;
  renderer: IslandRenderer<Props>;
  props: Props;
  propsRevision: number;
  firstScreen: boolean;
  notified: boolean;
  active: boolean;
}

type MainThreadEventBridge = (
  replyId: number,
  event: IslandEvent,
) => Promise<IslandEventDispatchResult | undefined>;

interface IslandContainer<Props> {
  attach(
    element: MainThread.Element,
    input: ContainerInput<Props>,
    report: (error: unknown, isMountError?: boolean) => void,
    notifyMountSuccess?: () => void,
    emitEvent?: MainThreadEventBridge,
  ): () => void;
  resolveReply(replyId: number, value: unknown): void;
}

interface ContainerInput<Props> {
  url: string;
  name: string;
  props: Props;
  mainRef: ViewProps['main-thread:ref'];
  bundleName: string | undefined;
  backgroundReady: boolean;
  showingFallback: boolean;
  firstScreen: boolean;
  propsRevision: number;
  refRevision: number;
}

function createIslandContainer<Props>(): IslandContainer<Props> {
  'main thread';
  let containerId: number | undefined;
  let release: ((report?: (error: unknown) => void) => void) | undefined;
  let lease: object | undefined;
  let instance: MountedIsland<Props> | undefined;
  let failedFirstMount: Pick<ContainerInput<Props>, 'url' | 'name'> | undefined;
  let refRevision: number | undefined;
  let unbind: (() => void) | undefined;
  let currentEmit: MainThreadEventBridge | undefined;
  let nextReplyId = 0;
  const pendingReplies = new Map<number, (value: unknown) => void>();

  function clearPendingReplies(): void {
    for (const resolve of pendingReplies.values()) {
      resolve(undefined);
    }
    pendingReplies.clear();
  }

  function bindContainer(
    container: ElementRef,
    report: (error: unknown) => void,
  ): void {
    const nextId = globalThis.__GetElementUniqueID(container);
    if (containerId === nextId) return;
    release?.();
    // Snapshot may reuse the view and skip the previous ref cleanup on reload.
    const registryKey = Symbol.for('@lynx-js/islands/container-releases');
    const host = lynx as typeof lynx & {
      [registryKey]?: Map<number, () => void>;
    };
    const releases = host[registryKey] ??= new Map();
    releases.get(nextId)?.();
    containerId = nextId;
    release = (reportCleanup = report) => {
      releases.delete(nextId);
      const previousUnbind = unbind;
      const previousInstance = instance;
      containerId = undefined;
      release = undefined;
      instance = undefined;
      failedFirstMount = undefined;
      unbind = undefined;
      refRevision = undefined;
      lease = undefined;
      currentEmit = undefined;
      if (previousInstance) previousInstance.active = false;
      clearPendingReplies();
      try {
        previousUnbind?.();
      } catch (error) {
        reportCleanup(error);
      }
      try {
        previousInstance?.renderer.dispose();
      } catch (error) {
        reportCleanup(error);
      }
    };
    releases.set(nextId, release);
  }

  function bindRef(
    element: MainThread.Element,
    input: ContainerInput<Props>,
    report: (error: unknown) => void,
  ): void {
    if (refRevision === input.refRevision) return;
    try {
      unbind?.();
    } catch (error) {
      report(error);
    }
    unbind = undefined;
    refRevision = input.refRevision;
    const ref = input.mainRef;
    try {
      if (typeof ref === 'function') {
        unbind = () => {
          ref(null);
        };
        const cleanup = ref(element);
        if (typeof cleanup === 'function') unbind = cleanup;
      } else if (ref) {
        ref.current = element;
        unbind = () => {
          if (ref.current === element) ref.current = null;
        };
      }
    } catch (error) {
      report(error);
    }
  }

  function updateRenderer(
    container: ElementRef,
    input: ContainerInput<Props>,
    report: (error: unknown, isMountError?: boolean) => void,
    notifyMountSuccess?: () => void,
  ): void {
    if (
      instance && (instance.url !== input.url || instance.name !== input.name)
    ) {
      instance.active = false;
      clearPendingReplies();
      const previous = instance.renderer;
      instance = undefined;
      try {
        previous.dispose();
      } catch (error) {
        report(error);
      }
    }
    // The first-screen error is replayed to BTS when its worklet hydrates.
    // Reattaching that same ref must not mount the failed entry a second time.
    const failed = failedFirstMount;
    failedFirstMount = undefined;
    if (
      failed && !input.firstScreen && failed.url === input.url
      && failed.name === input.name
    ) return;
    try {
      if (!input.showingFallback && !instance && input.bundleName) {
        const mounted: MountedIsland<Props> = {
          url: input.url,
          name: input.name,
          renderer: undefined as unknown as IslandRenderer<Props>,
          props: input.props,
          propsRevision: input.propsRevision,
          firstScreen: input.firstScreen,
          notified: false,
          active: true,
        };
        const emit = (event: IslandEvent): Promise<unknown> => {
          if (!mounted.active || !currentEmit) {
            return Promise.resolve(undefined);
          }
          const replyId = ++nextReplyId;
          const bridge = currentEmit;
          return new Promise(resolve => {
            pendingReplies.set(replyId, resolve);
            void bridge(replyId, event).then(result => {
              if (!result || result.done) {
                const finish = pendingReplies.get(replyId);
                if (finish) {
                  pendingReplies.delete(replyId);
                  finish(mounted.active ? result?.value : undefined);
                }
              }
            }, () => {
              const finish = pendingReplies.get(replyId);
              if (finish) {
                pendingReplies.delete(replyId);
                finish(undefined);
              }
            });
          });
        };
        try {
          mounted.renderer = mountIsland(
            input.bundleName,
            input.name,
            container,
            input.props,
            emit,
          );
        } catch (error) {
          if (input.firstScreen) {
            failedFirstMount = { url: input.url, name: input.name };
          }
          mounted.active = false;
          clearPendingReplies();
          throw error;
        }
        instance = mounted;
        notifyMountSuccess?.();
      } else if (instance) {
        const hydrating = instance.firstScreen && !input.firstScreen;
        const changed = hydrating
          ? JSON.stringify(instance.props) !== JSON.stringify(input.props)
          : instance.propsRevision !== input.propsRevision;
        if (changed) instance.renderer.update(input.props);
        instance.props = input.props;
        instance.propsRevision = input.propsRevision;
        instance.firstScreen = input.firstScreen;
      }
      if (instance && input.backgroundReady && !instance.notified) {
        instance.notified = true;
        instance.renderer.onBackgroundReady?.(input.props);
      }
    } catch (error) {
      report(error, !instance);
    }
  }

  return {
    attach(element, input, report, notifyMountSuccess, emitEvent) {
      // ReactLynx's main-thread ref wraps the native handle in a non-enumerable getter.
      const container =
        (element as MainThread.Element & { readonly element: ElementRef })
          .element;
      bindContainer(container, report);
      currentEmit = emitEvent;
      if (!emitEvent) clearPendingReplies();
      bindRef(element, input, report);
      updateRenderer(container, input, report, notifyMountSuccess);

      // A ref replacement reattaches in the same commit. Only the last lease can unmount.
      const currentLease = {};
      lease = currentLease;
      return () => {
        void Promise.resolve().then(() => {
          if (lease === currentLease) release?.(report);
        });
      };
    },
    resolveReply(replyId, value) {
      const finish = pendingReplies.get(replyId);
      if (!finish) return;
      pendingReplies.delete(replyId);
      finish(value);
    },
  };
}

export function useIslandRenderer<Props>({
  url,
  name,
  instanceId,
  props,
  mainRef,
  bundleName,
  backgroundReady,
  hadMountError,
  showingFallback,
  hasOnEvent,
  replyResolverRef,
  onIslandEvent,
  onMainThreadError,
  onMountSuccess,
}: IslandResource & {
  props: Props;
  mainRef: ViewProps['main-thread:ref'];
  showingFallback: boolean;
}): (element: MainThread.Element | null) => (() => void) | undefined {
  // Compare identities before worklet captures are serialized for the main thread.
  const tracked =
    useRef({ props, propsRevision: 0, mainRef, refRevision: 0 }).current;
  if (!Object.is(tracked.props, props)) {
    tracked.props = props;
    tracked.propsRevision++;
  }
  if (tracked.mainRef !== mainRef) {
    tracked.mainRef = mainRef;
    tracked.refRevision++;
  }
  const { propsRevision, refRevision } = tracked;
  const firstScreen = __MAIN_THREAD__;
  const containerRef = useMainThreadRef<IslandContainer<Props>>();
  const resolveReplyOnMainThread = (
    replyId: number,
    payload: { value?: unknown },
  ): void => {
    'main thread';
    containerRef.current?.resolveReply(replyId, payload.value);
  };
  if (!__MAIN_THREAD__) {
    replyResolverRef.current = (replyId: number, value: unknown): void => {
      void runOnMainThread(resolveReplyOnMainThread)(
        replyId,
        value === undefined ? {} : { value },
      );
    };
  }
  return element => {
    'main thread';
    if (!element) return undefined;
    const container = containerRef.current ??= createIslandContainer<Props>();
    const reportOnBackground = runOnBackground(onMainThreadError);
    const notifyMountSuccessOnBackground = hadMountError
      ? runOnBackground(onMountSuccess)
      : undefined;
    const emitOnBackground = hasOnEvent
      ? runOnBackground(onIslandEvent)
      : undefined;
    return container.attach(
      element,
      {
        url,
        name,
        props,
        mainRef,
        bundleName,
        backgroundReady,
        showingFallback,
        firstScreen,
        propsRevision,
        refRevision,
      },
      (error, isMountError = false) => {
        void reportOnBackground(instanceId, String(error), isMountError);
      },
      notifyMountSuccessOnBackground
        ? () => {
          void notifyMountSuccessOnBackground(instanceId);
        }
        : undefined,
      emitOnBackground
        ? (replyId, event) =>
          emitOnBackground(
            instanceId,
            replyId,
            event,
          ) as Promise<IslandEventDispatchResult | undefined>
        : undefined,
    );
  };
}
