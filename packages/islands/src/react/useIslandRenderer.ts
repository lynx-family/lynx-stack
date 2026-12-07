// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  runOnBackground,
  useEffect,
  useMainThreadRef,
  useMemo,
  useRef,
} from '@lynx-js/react';
import type { ElementRef } from '@lynx-js/type-element-api';
import type { MainThread, ViewProps } from '@lynx-js/types';

import {
  allocateIslandInstanceId,
  registerIslandEventListener,
} from '../background.js';
import type { IslandEvent } from '../background.js';
import { mountIsland } from '../main.js' with { runtime: 'shared' };
import type { IslandRenderer } from '../main.js';
import type { IslandResource } from './useIsland.js';

interface MountedIsland<Props> {
  url: string;
  name: string;
  renderer: IslandRenderer<Props>;
  props: Props;
  propsRevision: number;
  firstScreen: boolean;
  notified: boolean;
}

interface IslandContainer<Props> {
  attach(
    element: MainThread.Element,
    input: ContainerInput<Props>,
    report: (error: unknown) => void,
  ): () => void;
}

interface ContainerInput<Props> {
  url: string;
  name: string;
  instanceId: string;
  props: Props;
  mainRef: ViewProps['main-thread:ref'];
  bundleName: string | undefined;
  backgroundReady: boolean;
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
  let refRevision: number | undefined;
  let unbind: (() => void) | undefined;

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
      unbind = undefined;
      refRevision = undefined;
      lease = undefined;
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
          ref.current = null;
        };
      }
    } catch (error) {
      report(error);
    }
  }

  function updateRenderer(
    container: ElementRef,
    input: ContainerInput<Props>,
    report: (error: unknown) => void,
  ): void {
    if (
      instance && (instance.url !== input.url || instance.name !== input.name)
    ) {
      const previous = instance.renderer;
      instance = undefined;
      try {
        previous.dispose();
      } catch (error) {
        report(error);
      }
    }
    try {
      if (!instance && input.bundleName) {
        instance = {
          url: input.url,
          name: input.name,
          renderer: mountIsland(
            input.bundleName,
            input.name,
            container,
            input.props,
          ),
          props: input.props,
          propsRevision: input.propsRevision,
          firstScreen: input.firstScreen,
          notified: false,
        };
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
        instance.renderer.onBackgroundReady?.(input.props, {
          instanceId: input.instanceId,
        });
      }
    } catch (error) {
      report(error);
    }
  }

  return {
    attach(element, input, report) {
      // ReactLynx's main-thread ref wraps the native handle in a non-enumerable getter.
      const container =
        (element as MainThread.Element & { readonly element: ElementRef })
          .element;
      bindContainer(container, report);
      bindRef(element, input, report);
      updateRenderer(container, input, report);

      // A ref replacement reattaches in the same commit. Only the last lease can unmount.
      const currentLease = {};
      lease = currentLease;
      return () => {
        void Promise.resolve().then(() => {
          if (lease === currentLease) release?.(report);
        });
      };
    },
  };
}

export function useIslandRenderer<Props, Event extends IslandEvent>({
  url,
  name,
  props,
  mainRef,
  bundleName,
  backgroundReady,
  report,
  onEvent,
}: IslandResource & {
  props: Props;
  mainRef: ViewProps['main-thread:ref'];
  onEvent: ((this: void, event: Event) => void) | undefined;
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
  const owner = useMemo(() => ({
    instanceId: __MAIN_THREAD__ ? '' : allocateIslandInstanceId(),
  }), [url, name]);
  const { instanceId } = owner;
  const listener = useRef({ owner, onEvent, report });
  listener.current = { owner, onEvent, report };
  const listening = onEvent !== undefined;
  useEffect(() => {
    if (!listening) return undefined;
    return registerIslandEventListener<Event>(instanceId, event => {
      if (listener.current.owner !== owner) return;
      const handler = listener.current.onEvent;
      try {
        handler?.(event);
      } catch (error) {
        const reportError = listener.current.report;
        reportError(String(error));
      }
    });
  }, [instanceId, listening, owner]);
  useEffect(() => () => {
    listener.current.onEvent = undefined;
  }, []);
  return element => {
    'main thread';
    if (!element) return undefined;
    const container = containerRef.current ??= createIslandContainer<Props>();
    const reportOnBackground = runOnBackground(report);
    return container.attach(element, {
      url,
      name,
      instanceId,
      props,
      mainRef,
      bundleName,
      backgroundReady,
      firstScreen,
      propsRevision,
      refRevision,
    }, error => {
      void reportOnBackground(String(error));
    });
  };
}
