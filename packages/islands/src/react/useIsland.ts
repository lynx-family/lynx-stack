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

import {
  allocateIslandInstanceId,
  initializeIslandBackground,
  registerIslandEventListener,
} from '../background.js';
import type { IslandEvent } from '../background.js';
import { clearFailedIslandBundle, requestIslandBundle } from '../bundle.js';
import type { IslandEventCallback } from '../emit-island-event.js';
import type { IslandEntry } from '../entry.js';
import { useIslandMetrics } from './useIslandMetrics.js';
import type { IslandMetricsCallback } from './useIslandMetrics.js';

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

export interface IslandResource {
  url: string;
  name: string;
  instanceId: string;
  bundleName: string | undefined;
  backgroundReady: boolean;
  hadMountError: boolean;
  timingFlag: string | undefined;
  fallbackState: IslandFallbackState | undefined;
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

type IslandEventHandler<Event extends IslandEvent> = (
  this: void,
  event: Event,
  callback?: IslandEventCallback,
) => void;

function useIslandEventSubscription<Event extends IslandEvent>(
  instanceId: string,
  onEvent: IslandEventHandler<Event> | undefined,
  report: (message: string) => void,
): boolean {
  const listening = onEvent !== undefined;
  const subscription = useMemo(
    () => listening ? { instanceId } : undefined,
    [instanceId, listening],
  );
  const latest = useRef({ subscription, onEvent, report });
  latest.current = { subscription, onEvent, report };
  const [installed, setInstalled] = useState<typeof subscription>();
  useEffect(() => {
    if (!subscription) return;
    const unsubscribe = registerIslandEventListener<Event>(
      subscription.instanceId,
      (event, callback) => {
        if (latest.current.subscription !== subscription) return;
        const handler = latest.current.onEvent;
        const reply = callback
          ? (...args: [result?: unknown]) => {
            if (latest.current.subscription !== subscription) return;
            callback(...args);
          }
          : undefined;
        try {
          if (reply) {
            handler?.(event, reply);
          } else {
            handler?.(event);
          }
        } catch (error) {
          latest.current.report(String(error));
        }
      },
    );
    setInstalled(subscription);
    return unsubscribe;
  }, [subscription]);
  return !subscription || installed === subscription;
}

export function useIsland<Event extends IslandEvent>(
  entry: IslandEntry,
  onEvent: IslandEventHandler<Event> | undefined,
  report: (message: string) => void = reportIslandError,
  onMetrics?: IslandMetricsCallback,
  userTimingFlag?: string,
): IslandResource {
  const { url = 'default', name, mode = 'async' } = entry;
  const [attempt, setAttempt] = useState(0);
  const bundleName = requestIslandBundle(url, mode);
  const instanceId = useMemo(
    () => __MAIN_THREAD__ ? '' : allocateIslandInstanceId(),
    [url, name, attempt],
  );
  const subscriptionReady = useIslandEventSubscription(
    instanceId,
    onEvent,
    report,
  );
  const { timingFlag, recordLoad, recordError } = useIslandMetrics(
    entry,
    instanceId,
    bundleName !== undefined,
    onMetrics,
    report,
    userTimingFlag,
  );
  const [result, setResult] = useState<{
    instanceId: string;
    error?: string;
    downloadFailed?: boolean;
  }>();
  const [mountError, setMountError] = useState<{
    instanceId: string;
    error: string;
  }>();
  const reportedError = useRef<string | undefined>(undefined);
  const latestMount = useRef({ instanceId, url, report });
  latestMount.current = { instanceId, url, report };

  const retryMount = useCallback((failedInstanceId: string) => {
    'background only';
    if (failedInstanceId !== latestMount.current.instanceId) return;
    latestMount.current.instanceId = '';
    clearFailedIslandBundle(latestMount.current.url);
    setAttempt(current => current + 1);
  }, []);

  const onMainThreadError = useCallback(
    (failedInstanceId: string, message: string, isMountError: boolean) => {
      'background only';
      if (isMountError && failedInstanceId !== latestMount.current.instanceId) {
        return;
      }
      latestMount.current.report(message);
      if (isMountError) {
        setMountError(current =>
          current?.instanceId === failedInstanceId
            ? current
            : { instanceId: failedInstanceId, error: message }
        );
        recordError(failedInstanceId, message);
      }
    },
    [recordError],
  );

  const onMountSuccess = useCallback((mountedInstanceId: string) => {
    'background only';
    if (mountedInstanceId !== latestMount.current.instanceId) return;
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
        downloadFailed: requestIslandBundle(url) === undefined,
      });
    });
    return () => {
      active = false;
      if (latestMount.current.instanceId === instanceId) {
        latestMount.current.instanceId = '';
      }
    };
  }, [url, name, instanceId, recordLoad, recordError]);

  const matchesMount = result?.instanceId === instanceId;
  const error = matchesMount ? result.error : undefined;
  const shouldRecover = Boolean(
    matchesMount && result.downloadFailed && bundleName,
  );
  // Restart background initialization if a shared bundle download later recovered.
  useEffect(() => {
    if (shouldRecover) {
      setAttempt(current => current + 1);
    }
  }, [shouldRecover]);

  // Report each failure once to the latest handler without restarting initialization.
  useEffect(() => {
    if (error !== undefined && reportedError.current !== instanceId) {
      reportedError.current = instanceId;
      report(error);
    }
  }, [instanceId, error, report]);

  const hadMountError = mountError?.instanceId === instanceId;
  let fallbackError: string | undefined;
  if (hadMountError) {
    fallbackError = mountError.error;
  } else if (!bundleName) {
    fallbackError = error;
  }

  let fallbackState: IslandFallbackState | undefined;
  if (fallbackError !== undefined) {
    fallbackState = {
      status: 'error',
      error: fallbackError,
      retry: () => {
        retryMount(instanceId);
      },
    };
  } else if (!bundleName) {
    fallbackState = { status: 'loading' };
  }

  return {
    url,
    name,
    instanceId,
    bundleName,
    backgroundReady: matchesMount && error === undefined && subscriptionReady,
    hadMountError,
    timingFlag,
    fallbackState,
    onMainThreadError,
    onMountSuccess,
  };
}
