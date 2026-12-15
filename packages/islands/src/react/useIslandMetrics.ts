// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { useCallback, useEffect, useRef } from '@lynx-js/react';

import type { IslandEntry } from '../entry.js';
import { registerIslandPipelineObserver } from '../metrics.js';
import type { IslandMetrics } from '../metrics.js';

export type IslandMetricsCallback = (
  this: void,
  metrics: IslandMetrics,
) => void;

interface MountMetricsState {
  instanceId: string;
  entry: IslandEntry;
  cacheHit: boolean;
  hasBundle: boolean;
  loadDuration: number | undefined;
  pipeline: IslandMetrics['pipeline'];
  error: string | undefined;
  awaitingPipeline: boolean;
  emitted: boolean;
  cancelObserver: (() => void) | undefined;
}

export function useIslandMetrics(
  entry: IslandEntry,
  instanceId: string,
  hasBundle: boolean,
  wasCached: boolean,
  onMetrics: IslandMetricsCallback | undefined,
  report: (message: string) => void,
  userTimingFlag: string | undefined,
): {
  timingFlag: string | undefined;
  recordLoad: (targetInstanceId: string, loadDuration: number) => void;
  recordError: (
    targetInstanceId: string,
    error: string,
    loadDuration?: number,
  ) => void;
} {
  const ref = useRef<{
    onMetrics: IslandMetricsCallback | undefined;
    report: (message: string) => void;
    mount: MountMetricsState | undefined;
  }>({ onMetrics, report, mount: undefined });
  ref.current.onMetrics = onMetrics;
  ref.current.report = report;
  if (ref.current.mount?.instanceId === instanceId) {
    ref.current.mount.hasBundle = hasBundle;
  } else {
    ref.current.mount = {
      instanceId,
      entry: { ...entry },
      cacheHit: wasCached,
      hasBundle,
      loadDuration: undefined,
      pipeline: undefined,
      error: undefined,
      awaitingPipeline: false,
      emitted: false,
      cancelObserver: undefined,
    };
  }

  const flushMount = useCallback((mount: MountMetricsState) => {
    'background only';
    const { onMetrics: notify, report: reportError } = ref.current;
    if (mount.emitted || !notify) return;
    if (mount.error === undefined) {
      if (mount.loadDuration === undefined) return;
      if (mount.awaitingPipeline && mount.pipeline === undefined) return;
    }
    mount.emitted = true;
    mount.cancelObserver?.();
    mount.cancelObserver = undefined;
    const snapshot: IslandMetrics = {
      entry: mount.entry,
      cacheHit: mount.cacheHit,
      ...(mount.loadDuration === undefined
        ? undefined
        : { loadDuration: mount.loadDuration }),
      ...(mount.pipeline === undefined
        ? undefined
        : { pipeline: mount.pipeline }),
      ...(mount.error === undefined ? undefined : { error: mount.error }),
    };
    try {
      notify(snapshot);
    } catch (error) {
      reportError(String(error));
    }
  }, []);

  const recordLoad = useCallback(
    (targetInstanceId: string, loadDuration: number) => {
      'background only';
      const mount = ref.current.mount;
      if (mount?.instanceId !== targetInstanceId) return;
      mount.loadDuration = loadDuration;
      flushMount(mount);
    },
    [flushMount],
  );

  const recordError = useCallback(
    (targetInstanceId: string, error: string, loadDuration?: number) => {
      'background only';
      const mount = ref.current.mount;
      if (mount?.instanceId !== targetInstanceId) return;
      if (loadDuration !== undefined) mount.loadDuration = loadDuration;
      mount.error = error;
      flushMount(mount);
    },
    [flushMount],
  );

  const customFlag = userTimingFlag === '' ? undefined : userTimingFlag;
  const observedFlag = onMetrics !== undefined && instanceId
    ? (customFlag ?? instanceId)
    : undefined;

  useEffect(() => {
    const mount = ref.current.mount;
    if (!mount || !observedFlag || mount.emitted) {
      if (mount) mount.awaitingPipeline = false;
      return;
    }
    let active = true;
    const unsubscribe = registerIslandPipelineObserver(
      observedFlag,
      pipeline => {
        if (!active || !mount.hasBundle) return;
        active = false;
        unsubscribe?.();
        mount.pipeline = pipeline;
        flushMount(mount);
      },
    );
    mount.awaitingPipeline = unsubscribe !== undefined;
    if (!unsubscribe) return;
    const cancel = () => {
      if (!active) return;
      active = false;
      unsubscribe();
    };
    mount.cancelObserver = cancel;
    return () => {
      if (mount.cancelObserver === cancel) mount.cancelObserver = undefined;
      cancel();
    };
  }, [observedFlag, instanceId, flushMount]);

  // Flush loadDuration if this mount unmounts or switches entries before paint arrives.
  useEffect(() => {
    const mount = ref.current.mount;
    return () => {
      if (!mount) return;
      mount.awaitingPipeline = false;
      flushMount(mount);
    };
  }, [instanceId, flushMount]);

  const timingFlag = customFlag
    ?? (onMetrics !== undefined && hasBundle && instanceId
      ? instanceId
      : userTimingFlag);
  return { timingFlag, recordLoad, recordError };
}
