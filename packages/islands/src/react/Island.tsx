// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  forwardRef,
  runOnBackground,
  useCallback,
  useEffect,
  useMainThreadRef,
  useRef,
  useState,
} from '@lynx-js/react';
import type { ForwardedRef, ReactNode } from '@lynx-js/react';
import { useId } from '@lynx-js/react/hooks';
import type { MainThread, NodesRef, ViewProps } from '@lynx-js/types';

import { prepareIsland } from '../background.js';
import type { IslandRenderer } from '../main.js';
import { mountIsland } from '../main.js' with { runtime: 'shared' };

/** Inputs for an external island in a ReactLynx host. @public */
export type IslandProps<Props> = Omit<ViewProps, 'children'> & {
  /** URL of the external island bundle. */
  entry: string;
  /** Logical entry name in the external bundle. */
  name: string;
  /** Serializable data passed to this island instance. */
  props: Props;
  /** Handle loading and rendering errors on the background thread. @defaultValue Report through lynx.reportError. */
  onError?: (message: string) => void;
};

/**
 * Render a remote island in a ReactLynx view and dispose it on unmount.
 * @example
 * ```tsx
 * <Island entry={bundleUrl} name="card" props={{ title: 'Hello' }} />
 * ```
 * @public
 */
export const Island: <Props>(options: IslandProps<Props>) => ReactNode =
  forwardRef(
    function Island<Props,>(
      options: IslandProps<Props>,
      ref: ForwardedRef<NodesRef>,
    ) {
      return (
        <IslandView
          key={JSON.stringify([options.entry, options.name])}
          {...options}
          rootRef={ref}
        />
      );
    },
  );

function IslandView<Props>({
  entry,
  name,
  props,
  onError,
  rootRef,
  'main-thread:ref': mainRef,
  ...viewProps
}: IslandProps<Props> & { rootRef: ForwardedRef<NodesRef> }) {
  const generatedId = useId();
  const id = viewProps.id ?? 'lynx-island-' + generatedId;
  const [bundleName, setBundleName] = useState<string>();
  const state = useMainThreadRef<
    { renderer?: IslandRenderer<Props>; revision: number }
  >({ revision: 0 });

  const errorHandler = useRef(onError);
  errorHandler.current = onError;
  const report = useCallback((message: string) => {
    'background only';
    if (errorHandler.current) errorHandler.current(message);
    else lynx.reportError(message);
  }, []);

  useEffect(() => {
    let active = true;
    void prepareIsland(entry, name).then(
      url => {
        if (active) setBundleName(url);
      },
      error => {
        if (active) report(String(error));
      },
    );
    return () => {
      active = false;
    };
  }, [entry, name, report]);

  function attach(element: MainThread.Element | null) {
    'main thread';
    const slot = state.current;
    const revision = ++slot.revision;
    if (!element) return;
    const cleanupRef = typeof mainRef === 'function'
      ? mainRef(element)
      : undefined;
    if (mainRef && typeof mainRef !== 'function') mainRef.current = element;
    if (bundleName) {
      try {
        if (slot.renderer) slot.renderer.update(props);
        else slot.renderer = mountIsland(bundleName, name, '#' + id, props);
      } catch (error) {
        void runOnBackground(report)(String(error));
      }
    }
    return () => {
      if (typeof cleanupRef === 'function') cleanupRef();
      else if (typeof mainRef === 'function') mainRef(null);
      else if (mainRef) mainRef.current = null;
      // A props update replaces the ref on the same view in the same commit.
      // Wait for that handoff before disposing an instance on actual unmount.
      void Promise.resolve().then(() => {
        if (slot.revision === revision) {
          const renderer = slot.renderer;
          delete slot.renderer;
          renderer?.dispose();
        }
      }).catch(error => lynx.reportError(String(error)));
    };
  }

  return <view {...viewProps} id={id} ref={rootRef} main-thread:ref={attach} />;
}
