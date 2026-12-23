// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/**
 * Mocked Chrome DevTools Protocol (CDP) bridge for `<lynx-view>` elements.
 *
 * @packageDocumentation
 */

import { LynxCDPSession } from './session.js';

export { LynxCDPSession } from './session.js';
export * from './types.js';

const sessions = new WeakMap<HTMLElement, LynxCDPSession>();

/** Returns or lazily creates the mocked CDP session attached to `lynxView`. */
export function getCDPSession(lynxView: HTMLElement): LynxCDPSession {
  let session = sessions.get(lynxView);
  if (!session || session.isDisposed) {
    session = new LynxCDPSession(lynxView);
    sessions.set(lynxView, session);
  }
  return session;
}
