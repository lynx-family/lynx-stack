// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { forwardRef } from '@lynx-js/react';
import type { ForwardedRef, ReactNode } from '@lynx-js/react';
import type { NodesRef, ViewProps } from '@lynx-js/types';

import type { IslandEvent } from '../background.js';
import type { IslandEventCallback } from '../emit-island-event.js';
import type { IslandEntry } from '../entry.js';
import { useIsland } from './useIsland.js';
import { useIslandRenderer } from './useIslandRenderer.js';

/** Inputs for an island in a ReactLynx host. @public */
export type IslandProps<Props, Event extends IslandEvent = IslandEvent> =
  & Omit<ViewProps, 'children'>
  & {
    /** External or locally bundled entry to render. */
    entry: IslandEntry;
    /** Serializable data passed to this island instance. */
    props: Props;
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
      onEvent,
      onError,
      'main-thread:ref': mainRef,
      ...viewProps
    }: IslandProps<Props, Event>,
    ref: ForwardedRef<NodesRef>,
  ) {
    const resource = useIsland(entry, onEvent, onError);
    const attach = useIslandRenderer({
      props,
      mainRef,
      ...resource,
    });
    return <view {...viewProps} ref={ref} main-thread:ref={attach} />;
  },
);
