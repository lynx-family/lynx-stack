// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { forwardRef } from '@lynx-js/react';
import type { ForwardedRef, ReactNode } from '@lynx-js/react';
import { useId } from '@lynx-js/react/hooks';
import type { NodesRef, ViewProps } from '@lynx-js/types';

import { useIsland } from './useIsland.js';
import { useIslandRenderer } from './useIslandRenderer.js';

/** Identifies a logical entry in an external island bundle. @public */
export interface IslandEntry {
  /** URL of the external island bundle. */
  url: string;
  /** Logical entry name in the external bundle. */
  name: string;
}

/** Inputs for an external island in a ReactLynx host. @public */
export type IslandProps<Props> = Omit<ViewProps, 'children' | 'name'> & {
  /** External bundle entry to render. */
  entry: IslandEntry;
  /** Serializable data passed to this island instance. */
  props: Props;
  /** Handle loading and rendering errors on the background thread. @defaultValue Report through lynx.reportError. */
  onError?: (message: string) => void;
};

/**
 * Render a remote island in a ReactLynx view and dispose it on unmount.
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
      const generatedId = useId();
      const id = viewProps.id ?? 'lynx-island-' + generatedId;
      const resource = useIsland(entry.url, entry.name, onError);
      const attach = useIslandRenderer({ id, props, mainRef, ...resource });
      return <view {...viewProps} id={id} ref={ref} main-thread:ref={attach} />;
    },
  );
