// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from '@lynx-js/react';

import { initializeIslandBackground } from '../background.js';
import type { IslandEvent } from '../background.js';
import {
  clearFailedIslandBundle,
  hasResolvedIslandBundle,
  requestIslandBundle,
} from '../bundle.js';
import type { IslandEntry } from '../entry.js';
import { useIslandMetrics } from './useIslandMetrics.js';
import type { IslandMetricsCallback } from './useIslandMetrics.js';

let nextMountId = 0;

/**
 * State passed to an `Island` `fallback` renderer while the island is loading
 * or has failed to load or mount.
 * @public
 */
export type IslandFallbackState =
  | {
    readonly status: 'loading';
    readonly error?: undefined;
    readonly retry?: undefined;
  }
  | {
    readonly status: 'error';
    readonly error: string;
    /** Clear any cached download failure for this URL and retry loading and mounting the island. */
    readonly retry: (this: void) => void;
  };

export interface IslandEventDispatchResult {
  readonly done: boolean;
  readonly value?: unknown;
}

export interface IslandResource {
  url: string;
  name: string;
  instanceId: string;
  bundleName: string | undefined;
  backgroundReady: boolean;
  hadMountError: boolean;
  timingFlag: string | undefined;
  fallbackState: IslandFallbackState | undefined;
  hasOnEvent: boolean;
  replyResolverRef: {
    current: ((replyId: number, value: unknown) => void) | undefined;
  };
  onIslandEvent: (
    emittedInstanceId: string,
    replyId: number,
    event: IslandEvent,
  ) => IslandEventDispatchResult;
  onMainThreadError: (
    instanceId: string,
    message: string,
    isMountError: boolean,
  ) => void;
  onMountSuccess: (instanceId: string) => void;
}

function reportIslandError(message: string): void {
  'background only';
  lynx.reportError(message);
}

function reportEventError(
  report: (message: string) => void,
  error: unknown,
): void {
  'background only';
  try {
    report(String(error));
  } catch (reportError) {
    if (report !== reportIslandError) {
      try {
        reportIslandError(String(reportError));
      } catch {
        // Keep emit settlement independent of error-reporter failures.
      }
    }
  }
}

type IslandEventHandler<Event extends IslandEvent> = (
  this: void,
  event: Event,
) => unknown;

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === 'object' || typeof value === 'function')
    && value !== null
    && typeof (value as { then?: unknown }).then === 'function'
  );
}

export function useIsland<Event extends IslandEvent>(
  entry: IslandEntry,
  onEvent: IslandEventHandler<Event> | undefined,
  report: (message: string) => void = reportIslandError,
  onMetrics?: IslandMetricsCallback,
  userTimingFlag?: string,
  hasFallback = false,
): IslandResource {
  const { url = 'default', name, mode = 'async' } = entry;
  const [attempt, setAttempt] = useState(0);
  const wasCached = hasResolvedIslandBundle(url);
  const resolvedBundle = requestIslandBundle(url, mode);
  // Match ReactLynx lazy-bundle: with `fallback` in `async` mode, warm the
  // cache on first screen without mounting so BTS hydration cannot tear down
  // a first-screen mount if its async fetch callback resolves after hydration.
  const bundleName = __MAIN_THREAD__ && hasFallback && mode !== 'sync'
      && url !== 'default'
    ? undefined
    : resolvedBundle;
  const instanceId = useMemo(
    () => __MAIN_THREAD__ ? '' : `island:${++nextMountId}`,
    [url, name, attempt],
  );
  const { timingFlag, recordLoad, recordError } = useIslandMetrics(
    entry,
    instanceId,
    bundleName !== undefined,
    wasCached,
    onMetrics,
    report,
    userTimingFlag,
  );
  const [result, setResult] = useState<{
    instanceId: string;
    error?: string;
    downloadFailed?: boolean;
    retryToken?: object;
  }>();
  const [mountError, setMountError] = useState<{
    instanceId: string;
    error: string;
    retryToken: object;
  }>();
  const latest = useRef({
    mounted: true,
    instanceId,
    url,
    hasFallback,
    onEvent,
    report,
    reportedError: undefined as string | undefined,
    retryToken: undefined as object | undefined,
  });
  latest.current.instanceId = instanceId;
  latest.current.url = url;
  latest.current.hasFallback = hasFallback;
  latest.current.onEvent = onEvent;
  latest.current.report = report;

  const replyResolverRef = useRef<
    ((replyId: number, value: unknown) => void) | undefined
  >(undefined);

  useEffect(() => {
    latest.current.mounted = true;
    return () => {
      latest.current.mounted = false;
    };
  }, []);

  const onIslandEvent = useCallback(
    (
      emittedInstanceId: string,
      replyId: number,
      event: IslandEvent,
    ): IslandEventDispatchResult => {
      'background only';
      const current = latest.current;
      if (
        !current.mounted
        || (emittedInstanceId && emittedInstanceId !== current.instanceId)
      ) {
        return { done: true };
      }
      const handler = current.onEvent;
      if (!handler) return { done: true };
      try {
        const output = handler(event as Event);
        if (isThenable(output)) {
          void Promise.resolve(output).then(
            value => {
              const active = latest.current.mounted
                && (!emittedInstanceId
                  || emittedInstanceId === latest.current.instanceId)
                && latest.current.onEvent !== undefined;
              replyResolverRef.current?.(replyId, active ? value : undefined);
            },
            error => {
              replyResolverRef.current?.(replyId, undefined);
              reportEventError(latest.current.report, error);
            },
          );
          return { done: false };
        }
        return { done: true, value: output };
      } catch (error) {
        reportEventError(latest.current.report, error);
        return { done: true };
      }
    },
    [],
  );

  const retryMount = useCallback((token: object) => {
    'background only';
    if (latest.current.retryToken !== token) return;
    latest.current.retryToken = undefined;
    clearFailedIslandBundle(latest.current.url);
    setAttempt(current => current + 1);
  }, []);

  const onMainThreadError = useCallback(
    (failedInstanceId: string, message: string, isMountError: boolean) => {
      'background only';
      const current = latest.current;
      if (
        isMountError
        && failedInstanceId
        && failedInstanceId !== current.instanceId
      ) {
        return;
      }
      current.report(message);
      if (!isMountError) return;
      const targetInstanceId = failedInstanceId || current.instanceId;
      if (targetInstanceId) recordError(targetInstanceId, message);
      if (current.hasFallback && targetInstanceId) {
        setMountError(prev =>
          prev?.instanceId === targetInstanceId
            ? prev
            : { instanceId: targetInstanceId, error: message, retryToken: {} }
        );
      }
    },
    [recordError],
  );

  const onMountSuccess = useCallback((mountedInstanceId: string) => {
    'background only';
    if (mountedInstanceId !== latest.current.instanceId) return;
    latest.current.retryToken = undefined;
    setMountError(current =>
      current?.instanceId === mountedInstanceId ? undefined : current
    );
  }, []);

  // Initialize the background entry on mount and whenever its URL or name changes.
  useEffect(() => {
    let active = true;
    const loadStart = Date.now();
    void initializeIslandBackground(url, name, () => active).then(() => {
      if (!active) return;
      recordLoad(instanceId, Math.max(0, Date.now() - loadStart));
      setResult({ instanceId });
    }, error => {
      if (!active) return;
      const message = String(error);
      recordError(instanceId, message, Math.max(0, Date.now() - loadStart));
      setResult({
        instanceId,
        error: message,
        downloadFailed: !hasResolvedIslandBundle(url),
        retryToken: {},
      });
    });
    return () => {
      active = false;
      if (latest.current.instanceId === instanceId) {
        latest.current.retryToken = undefined;
      }
    };
  }, [url, name, instanceId, recordLoad, recordError]);

  const matchesMount = result?.instanceId === instanceId;
  const error = matchesMount ? result.error : undefined;

  // Report each failure once to the latest handler without restarting initialization.
  useEffect(() => {
    if (error !== undefined && latest.current.reportedError !== instanceId) {
      latest.current.reportedError = instanceId;
      report(error);
    }
  }, [instanceId, error, report]);

  const hadMountError = mountError?.instanceId === instanceId;
  let fallbackError: string | undefined;
  let fallbackRetryToken: object | undefined;
  if (hadMountError) {
    fallbackError = mountError.error;
    fallbackRetryToken = mountError.retryToken;
  } else if (!bundleName || (matchesMount && result.downloadFailed)) {
    fallbackError = error;
    fallbackRetryToken = matchesMount ? result.retryToken : undefined;
  }

  let fallbackState: IslandFallbackState | undefined;
  if (fallbackError !== undefined && fallbackRetryToken !== undefined) {
    const retryToken = fallbackRetryToken;
    fallbackState = {
      status: 'error',
      error: fallbackError,
      retry: () => {
        retryMount(retryToken);
      },
    };
  } else if (!bundleName) {
    fallbackState = { status: 'loading' };
  }
  latest.current.retryToken = hasFallback && fallbackState?.status === 'error'
    ? fallbackRetryToken
    : undefined;

  return {
    url,
    name,
    instanceId,
    bundleName,
    backgroundReady: matchesMount && error === undefined,
    hadMountError,
    timingFlag,
    fallbackState,
    hasOnEvent: onEvent !== undefined,
    replyResolverRef,
    onIslandEvent,
    onMainThreadError,
    onMountSuccess,
  };
}
