// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { forwardRef } from '@lynx-js/react';
import type { ForwardedRef, ReactNode } from '@lynx-js/react';
import type { NodesRef, ViewProps } from '@lynx-js/types';

import type { IslandEntry } from '../entry.js';
import { useIsland } from './useIsland.js';
import { useIslandRenderer } from './useIslandRenderer.js';

/** Inputs for an island in a ReactLynx host. @public */
export type IslandProps<Props> = Omit<ViewProps, 'children'> & {
  /** External or locally bundled entry to render. */
  entry: IslandEntry;
  /** Serializable data passed to this island instance. */
  props: Props;
  /** Handle loading and rendering errors on the background thread. @defaultValue Report through lynx.reportError. */
  onError?: (message: string) => void;
};

/**
 * Render an island in a ReactLynx view and dispose it on unmount.
 * @example
 * ```tsx
 * <Island entry={{ url: bundleUrl, name: 'card' }} props={{ title: 'Hello' }} />
 * ```
 * @public
 */
export const Island: <Props>(options: IslandProps<Props>) => ReactNode =
  forwardRef(
    function Island<Props,>(
      { entry, props, onError, 'main-thread:ref': mainRef, ...viewProps }:
        IslandProps<Props>,
      ref: ForwardedRef<NodesRef>,
    ) {
      const resource = useIsland(
        entry.url ?? 'default',
        entry.name,
        onError,
        entry.mode,
      );
      const attach = useIslandRenderer({ props, mainRef, ...resource });
      return <view {...viewProps} ref={ref} main-thread:ref={attach} />;
    },
  );
