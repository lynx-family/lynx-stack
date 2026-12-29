// Copyright 2023 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import type { Rpc } from '@lynx-js/web-worker-rpc';
import { triggerElementMethodEndpoint } from '../../endpoints.js';
import type { LynxViewInstance } from '../LynxViewInstance.js';
import { AnimationOperation } from '../../../constants.js';
import { __QuerySelector } from '../elementAPIs/pureElementPAPIs.js';

export function registerTriggerElementMethodEndpointHandler(
  rpc: Rpc,
  lynxViewInstance: LynxViewInstance,
) {
  const animationMap = new Map<string, Animation | undefined>();

  rpc.registerHandler(
    triggerElementMethodEndpoint,
    (
      method,
      id,
      options,
    ) => {
      if (method === 'animate') {
        switch (options.operation) {
          case AnimationOperation.START:
            animationMap.set(
              options.id,
              (__QuerySelector(
                lynxViewInstance.rootDom as unknown as HTMLElement,
                id,
              ) as Element | null)?.animate(
                options.keyframes,
                options.timingOptions,
              ),
            );
            break;
          case AnimationOperation.PLAY:
            animationMap.get(options.id)?.play();
            break;
          case AnimationOperation.PAUSE:
            animationMap.get(options.id)?.pause();
            break;
          case AnimationOperation.CANCEL:
            animationMap.get(options.id)?.cancel();
            animationMap.delete(options.id);
            break;
          case AnimationOperation.FINISH:
            animationMap.get(options.id)?.finish();
            animationMap.delete(options.id);
            break;
        }
      } else if (method === 'setProperty') {
        const element = __QuerySelector(
          lynxViewInstance.rootDom as unknown as HTMLElement,
          id,
        ) as HTMLElement | null;
        if (element && options) {
          for (const [key, value] of Object.entries(options)) {
            lynxViewInstance.mainThreadGlobalThis.__AddInlineStyle(
              element,
              key,
              value,
            );
          }
        }
      }
    },
  );
}
