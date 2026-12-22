// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/**
 * Mocked Chrome DevTools Protocol (CDP) bridge for `<lynx-view>` elements.
 *
 * @packageDocumentation
 */

import { LynxCDPSession } from './session.js';
import type { CDPMethodMap } from './types.js';

export { LynxCDPSession } from './session.js';
export * from './types.js';

const CDP_SESSION_SYMBOL = Symbol.for('lynx.web-core.cdp.session');
const LYNX_VIEW_TAG_NAME = 'lynx-view';
const augmentedClasses = new WeakSet<CustomElementConstructor>();

interface LynxViewWithCDPSession extends HTMLElement {
  [CDP_SESSION_SYMBOL]?: LynxCDPSession;
}

/** Creates a new independent mocked CDP session attached to `lynxView`. */
export function createCDPSession(lynxView: HTMLElement): LynxCDPSession {
  return new LynxCDPSession(lynxView);
}

/** Returns or lazily creates the default mocked CDP session for `lynxView`. */
export function getCDPSession(lynxView: HTMLElement): LynxCDPSession {
  const host = lynxView as LynxViewWithCDPSession;
  let session = host[CDP_SESSION_SYMBOL];
  if (!session || session.isDisposed) {
    session = new LynxCDPSession(lynxView);
    host[CDP_SESSION_SYMBOL] = session;
  }
  return session;
}

function augmentLynxViewClass(elementClass: CustomElementConstructor): void {
  if (augmentedClasses.has(elementClass) || !elementClass.prototype) return;
  const proto = elementClass.prototype;

  if (!Object.prototype.hasOwnProperty.call(proto, 'cdp')) {
    Object.defineProperty(proto, 'cdp', {
      configurable: true,
      enumerable: false,
      get(this: HTMLElement): LynxCDPSession {
        return getCDPSession(this);
      },
    });
  }

  if (!Object.prototype.hasOwnProperty.call(proto, 'sendCDPCommand')) {
    Object.defineProperty(proto, 'sendCDPCommand', {
      configurable: true,
      enumerable: false,
      writable: true,
      value(
        this: HTMLElement,
        method: string,
        params?: Record<string, unknown>,
      ): Promise<unknown> {
        return getCDPSession(this).send(method, params);
      },
    });
  }

  augmentedClasses.add(elementClass);
}

const existing = customElements.get(LYNX_VIEW_TAG_NAME);
if (existing) {
  augmentLynxViewClass(existing);
} else {
  const define = Reflect.get(
    customElements,
    'define',
  ) as CustomElementRegistry['define'];
  customElements.define = function(name, elementClass, options) {
    if (name === LYNX_VIEW_TAG_NAME) augmentLynxViewClass(elementClass);
    Reflect.apply(
      define,
      this,
      options === undefined
        ? [name, elementClass]
        : [name, elementClass, options],
    );
  };
  void customElements.whenDefined(LYNX_VIEW_TAG_NAME).then(
    augmentLynxViewClass,
  );
}

declare module '../client/mainthread/LynxView.js' {
  interface LynxViewElement {
    /** Default mocked CDP session attached to this `<lynx-view>`. */
    readonly cdp: LynxCDPSession;
    /** Sends a mocked CDP command to this `<lynx-view>`. */
    sendCDPCommand<M extends keyof CDPMethodMap>(
      method: M,
      params?: CDPMethodMap[M]['params'],
    ): Promise<CDPMethodMap[M]['result']>;
    sendCDPCommand(
      method: string,
      params?: Record<string, unknown>,
    ): Promise<unknown>;
  }
}
