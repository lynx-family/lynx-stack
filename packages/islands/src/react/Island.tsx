// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { forwardRef } from '@lynx-js/react';
import type { ForwardedRef, ReactNode } from '@lynx-js/react';
import type { NodesRef, ViewProps } from '@lynx-js/types';

import type { IslandEvent } from '../background.js';
import type { IslandEventCallback } from '../emit-island-event.js';
import type { IslandEntry } from '../entry.js';
import type { IslandMetrics } from '../metrics.js';
import { useIsland } from './useIsland.js';
import type { IslandFallbackState } from './useIsland.js';
import { useIslandRenderer } from './useIslandRenderer.js';

/**
 * Fallback content rendered while an island is loading or has failed to load or mount.
 * Pass a static node or a render function receiving the current {@link IslandFallbackState}.
 * @public
 */
export type IslandFallback =
  | ReactNode
  | ((this: void, state: IslandFallbackState) => ReactNode);

/** Inputs for an island in a ReactLynx host. @public */
export type IslandProps<Props, Event extends IslandEvent = IslandEvent> =
  & Omit<ViewProps, 'children'>
  & {
    /** External or locally bundled entry to render. */
    entry: IslandEntry;
    /** Serializable data passed to this island instance. */
    props: Props;
    /**
     * Render placeholder or error content inside the host view while the island bundle is
     * loading or has failed to load or mount. Accepts a static `ReactNode` or a render
     * function receiving `{ status: 'loading' }` or `{ status: 'error', error, retry }`.
     * Runtime errors after mount and background-only script failures report through
     * `onError` without replacing mounted content.
     * @example
     * ```tsx
     * <Island
     *   entry={{ url: bundleUrl, name: 'card' }}
     *   props={{ title: 'Hello' }}
     *   fallback={({ status, error, retry }) =>
     *     status === 'error'
     *       ? <text bindtap={retry}>{error}</text>
     *       : <text>Loading...</text>
     *   }
     * />
     * ```
     */
    fallback?: IslandFallback | undefined;
    /**
     * Receive this instance's business events directly on the background thread.
     * When the producer provides a reply callback, it is passed as the optional
     * second argument and may be invoked at most once (with a JSON-serializable value
     * or no argument); calls after `onEvent` is removed or the mount switches entries
     * or unmounts are ignored.
     * Synchronous exceptions go to `onError`. The host does not await the handler;
     * async handlers must handle their own promise rejections.
     * @example
     * ```tsx
     * <Island entry={{ name: 'quote' }} props={{ symbol: 'LYNX' }} onEvent={handleQuote} />
     * ```
     */
    onEvent?:
      | ((
        this: void,
        event: Event,
        callback?: IslandEventCallback,
      ) => void)
      | undefined;
    /** Handle loading errors, rendering errors and synchronous exceptions from `onEvent` on the background thread. @defaultValue Report through lynx.reportError. */
    onError?: ((message: string) => void) | undefined;
    /**
     * Receive performance metrics once per mount on the background thread when the
     * island completes loading and first paint (reusing Lynx's native `PipelineEntry`
     * via `__lynx_timing_flag` and `lynx.performance.createObserver`), unmounts after
     * loading before paint, or fails to load or mount. Synchronous exceptions go to `onError`.
     * @example
     * ```tsx
     * <Island
     *   entry={{ url: bundleUrl, name: 'card' }}
     *   props={{ title: 'Hello' }}
     *   onMetrics={(metrics) => {
     *     console.log(metrics.loadDuration, metrics.pipeline?.paintEnd, metrics.error);
     *   }}
     * />
     * ```
     */
    onMetrics?: ((this: void, metrics: IslandMetrics) => void) | undefined;
  };

/**
 * Render an island in a ReactLynx view and dispose it on unmount.
 * @example
 * ```tsx
 * <Island entry={{ url: bundleUrl, name: 'card' }} props={{ title: 'Hello' }} />
 * ```
 * @public
 */
export const Island: <Props, Event extends IslandEvent = IslandEvent>(
  options: IslandProps<Props, Event>,
) => ReactNode = forwardRef<NodesRef, IslandProps<unknown, never>>(
  function Island<Props, Event extends IslandEvent>(
    {
      entry,
      props,
      fallback,
      onEvent,
      onError,
      onMetrics,
      __lynx_timing_flag: userTimingFlag,
      ...viewProps
    }: IslandProps<Props, Event>,
    ref: ForwardedRef<NodesRef>,
  ) {
    const resource = useIsland(
      entry,
      onEvent,
      onError,
      onMetrics,
      userTimingFlag,
      fallback !== undefined,
    );
    const fallbackState = fallback === undefined
      ? undefined
      : resource.fallbackState;
    const attach = useIslandRenderer({
      props,
      mainRef: viewProps['main-thread:ref'],
      showingFallback: fallbackState !== undefined,
      ...resource,
    });
    if (fallbackState !== undefined) {
      return (
        <view {...viewProps} key='fallback' ref={ref} main-thread:ref={attach}>
          {typeof fallback === 'function' ? fallback(fallbackState) : fallback}
        </view>
      );
    }
    const islandProps = resource.timingFlag === undefined
      ? viewProps
      : { ...viewProps, __lynx_timing_flag: resource.timingFlag };
    return (
      <view {...islandProps} key='island' ref={ref} main-thread:ref={attach} />
    );
  },
);
