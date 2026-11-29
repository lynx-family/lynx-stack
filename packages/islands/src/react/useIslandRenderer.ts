// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { runOnBackground, useMainThreadRef, useRef } from '@lynx-js/react';
import type { MainThread, ViewProps } from '@lynx-js/types';

import type { IslandRenderer } from '../main.js';
import { mountIsland } from '../main.js' with { runtime: 'shared' };
import type { IslandResource } from './useIsland.js';

interface MountedIsland<Props> {
  entry: string | undefined;
  name: string;
  renderer: IslandRenderer<Props>;
  props: Props;
  propsRevision: number;
  backgroundNotified: boolean;
}

export function useIslandRenderer<Props>({
  id,
  entry,
  name,
  props,
  mainRef,
  bundleName,
  backgroundReady,
  report,
}: IslandResource & {
  id: string;
  props: Props;
  mainRef: ViewProps['main-thread:ref'];
}): (element: MainThread.Element | null) => (() => void) | undefined {
  // A native view attribute can resend the whole ref closure, including a
  // fresh copy of unchanged props. Track their identity before serialization.
  const tracked = useRef({ props, revision: 0 }).current;
  if (!Object.is(tracked.props, props)) {
    tracked.props = props;
    tracked.revision++;
  }
  const propsRevision = tracked.revision;
  const state = useMainThreadRef<
    { instance?: MountedIsland<Props>; revision: number }
  >({ revision: 0 });

  return function attach(element) {
    'main thread';
    const slot = state.current;
    const revision = ++slot.revision;
    if (!element) return undefined;
    const cleanupRef = typeof mainRef === 'function'
      ? mainRef(element)
      : undefined;
    if (mainRef && typeof mainRef !== 'function') mainRef.current = element;
    try {
      let instance = slot.instance;
      if (instance && (instance.entry !== entry || instance.name !== name)) {
        delete slot.instance;
        instance.renderer.dispose();
        instance = undefined;
      }
      if (!instance && bundleName) {
        instance = {
          entry,
          name,
          renderer: mountIsland(bundleName, name, '#' + id, props),
          props,
          propsRevision,
          backgroundNotified: false,
        };
        slot.instance = instance;
      } else if (instance && instance.props !== props) {
        // Hydration transfers a new copy of the initial serializable props.
        const changed = instance.backgroundNotified
          ? instance.propsRevision !== propsRevision
          : JSON.stringify(instance.props) !== JSON.stringify(props);
        if (changed) {
          instance.renderer.update(props);
        }
        instance.props = props;
        instance.propsRevision = propsRevision;
      }
      if (backgroundReady && instance && !instance.backgroundNotified) {
        instance.backgroundNotified = true;
        instance.renderer.onBackgroundReady?.(props);
      }
    } catch (error) {
      void runOnBackground(report)(String(error));
    }
    return () => {
      // A props update replaces the ref on the same view in the same commit.
      // Wait for that handoff before disposing an instance on actual unmount.
      void Promise.resolve().then(() => {
        if (slot.revision === revision) {
          const instance = slot.instance;
          delete slot.instance;
          instance?.renderer.dispose();
        }
      }).catch(error => lynx.reportError(String(error)));
      if (typeof cleanupRef === 'function') cleanupRef();
      else if (typeof mainRef === 'function') mainRef(null);
      else if (mainRef) mainRef.current = null;
    };
  };
}
