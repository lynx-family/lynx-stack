// Copyright 2023 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import type { NativeApp } from '../../../../types/index.js';
import type { Rpc } from '@lynx-js/web-worker-rpc';
import { disposeEndpoint } from '../../../endpoints.js';
import { EngineMessageEventType } from '../../../../constants.js';
import type { LynxEngineContextImpl } from '../../../mainthread/LynxEngineContext.js';

export function registerDisposeHandler(
  rpc: Rpc,
  nativeApp: NativeApp,
  destroyCard: typeof import('@lynx-js/lynx-core/web')['destroyCard'],
  callDestroyLifetimeFun:
    typeof import('@lynx-js/lynx-core/web')['callDestroyLifetimeFun'],
  engineContext: LynxEngineContextImpl,
): void {
  rpc.registerHandler(disposeEndpoint, () => {
    const id = nativeApp.id;
    // Deliver locally while the card and its native APIs are still alive.
    engineContext.dispatchEvent({
      type: EngineMessageEventType.DestroyLifetime,
      data: undefined,
    });
    engineContext.dispose();
    // `callDestroyLifetimeFun` forwards to `tt.callDestroyLifetimeFun`, which is
    // injected by the ReactLynx background runtime (`injectTt`). Buildless
    // (vanilla / Lynx XML markup) cards run their own background script and
    // never install that hook, so lynx-core throws
    // "callDestroyLifetimeFun is not a function" for them. The framework
    // lifetime callback is optional, but `destroyCard` — which tears the app
    // down and drops it from `nativeGlobal.multiApps` — is not, so the throw
    // must not be allowed to skip it.
    try {
      callDestroyLifetimeFun(id);
    } catch (e) {
      // Nothing to report when the card simply has no framework lifetime hook;
      // a genuine failure inside a framework's callback is still surfaced.
      if (!isMissingLifetimeHookError(e)) {
        console.error(
          '[lynx-web] error while calling the card destroy lifetime hook',
          e,
        );
      }
    }
    try {
      destroyCard(id);
    } finally {
      // The loader reaches the RPC handlers of this card, and through them the
      // card itself. A group worker would keep every disposed card in memory.
      delete (globalThis as any)['napiLoaderOnRT' + id];
    }
  });
}

/**
 * Whether `error` is lynx-core complaining that the card never installed
 * `tt.callDestroyLifetimeFun`, as opposed to a framework lifetime callback
 * failing on its own.
 */
function isMissingLifetimeHookError(error: unknown): boolean {
  return error instanceof TypeError
    && error.message.includes('callDestroyLifetimeFun');
}
