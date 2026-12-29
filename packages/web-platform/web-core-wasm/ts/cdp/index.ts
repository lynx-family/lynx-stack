// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The `./cdp` entry: inspects the card a `LynxViewElement` shows through the
// methods of the Chrome DevTools Protocol, with the interface of
// `@lynx-js/web-core/cdp`. That entry reads the page. Here the page has only
// what the engine draws, so the card is read from the engine, and this is an
// implementation of its own.
//
// It is a program of its own, which the client does not import: a page that
// inspects nothing does not load it.

import { LynxCDPSession } from './session.ts';

export { LynxCDPSession } from './session.ts';
export * from './types.ts';

const sessions = new WeakMap<HTMLElement, LynxCDPSession>();

/** The session of `lynxView`, a new one if there is none or it was disposed. */
export function getCDPSession(lynxView: HTMLElement): LynxCDPSession {
  let session = sessions.get(lynxView);
  if (session === undefined || session.isDisposed) {
    session = new LynxCDPSession(lynxView);
    sessions.set(lynxView, session);
  }
  return session;
}
