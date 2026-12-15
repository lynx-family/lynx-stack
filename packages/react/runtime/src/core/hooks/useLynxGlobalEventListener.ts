// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import type { Unsubscribe } from '@lynx-js/lynx-runtime';
import { bindPage } from '@lynx-js/lynx-runtime/bts';
import { useEffect, useMemo, useRef } from '@lynx-js/react/hooks';

/**
 * `useLynxGlobalEventListener` helps you `addListener` as early as possible.
 *
 * @example
 *
 * Use this hooks to listen to event 'exposure' and event 'disexposure'
 *
 * ```jsx
 * function App() {
 *   useLynxGlobalEventListener('exposure', (e) => {
 *     console.log("exposure", e)
 *   })
 *   useLynxGlobalEventListener('disexposure', (e) => {
 *     console.log("disexposure", e)
 *   })
 *   return (
 *     <view
 *       style='width: 100px; height: 100px; background-color: red;'
 *       exposure-id='a'
 *     />
 *   )
 * }
 * ```
 *
 * @param eventName - Event name to listen
 * @param listener - Event handler
 * @public
 *
 * @group Hooks
 */
export function useLynxGlobalEventListener<T extends (...args: any[]) => void>(
  eventName: string,
  listener: T,
): void {
  'background only';

  const unsubscribeRef = useRef<Unsubscribe>(undefined);

  useMemo(() => {
    unsubscribeRef.current?.();
    unsubscribeRef.current = bindPage().onGlobalEvent(eventName, (...args: unknown[]) => {
      listener(...args);
    });
  }, [eventName, listener]);

  useEffect(() => {
    return () => {
      unsubscribeRef.current?.();
      unsubscribeRef.current = undefined;
    };
  }, []);
}
