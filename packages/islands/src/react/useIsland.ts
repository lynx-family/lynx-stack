// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  useCallback,
  useEffect,
  useImperativeHandle,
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
import { requestIslandBundle } from '../bundle.js';
import type { IslandEventCallback } from '../emit-island-event.js';
import type { IslandEntry } from '../entry.js';

export interface IslandResource {
  url: string;
  name: string;
  instanceId: string;
  bundleName: string | undefined;
  backgroundReady: boolean;
  report: (message: string) => void;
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
  // Invalidate synchronously during the unmount commit so earlier siblings'
  // passive cleanups cannot invoke saved replies or deliver stale events.
  const invalidateOnUnmount = useCallback((mounted: true | null) => {
    if (!mounted) latest.current.subscription = undefined;
  }, []);
  useImperativeHandle(invalidateOnUnmount, () => true as const, []);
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
          const reportError = latest.current.report;
          reportError(String(error));
        }
      },
    );
    setInstalled(subscription);
    return unsubscribe;
  }, [subscription]);
  return !subscription || installed === subscription;
}

export function useIsland<Event extends IslandEvent>(
  { url = 'default', name, mode = 'async' }: IslandEntry,
  onEvent: IslandEventHandler<Event> | undefined,
  report: (message: string) => void = reportIslandError,
): IslandResource {
  const bundleName = requestIslandBundle(url, mode);
  const instanceId = useMemo(
    () => __MAIN_THREAD__ ? '' : allocateIslandInstanceId(),
    [url, name],
  );
  const subscriptionReady = useIslandEventSubscription(
    instanceId,
    onEvent,
    report,
  );
  const [result, setResult] = useState<{
    instanceId: string;
    error?: string;
  }>();

  // Initialize the background entry on mount and whenever its URL or name changes.
  useEffect(() => {
    let active = true;
    void initializeIslandBackground(url, name, () => active).then(() => {
      if (active) {
        setResult({ instanceId });
      }
    }, error => {
      if (active) {
        setResult({ instanceId, error: String(error) });
      }
    });
    return () => {
      active = false;
    };
  }, [url, name, instanceId]);

  const matchesMount = result?.instanceId === instanceId;
  const error = matchesMount ? result.error : undefined;
  // Report each failure once to the latest handler without restarting initialization.
  useEffect(() => {
    if (error !== undefined) {
      setResult(undefined);
      report(error);
    }
  }, [error, report]);

  return {
    url,
    name,
    instanceId,
    bundleName,
    backgroundReady: matchesMount && error === undefined && subscriptionReady,
    report,
  };
}
