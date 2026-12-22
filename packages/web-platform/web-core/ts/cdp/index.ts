// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/**
 * Mocked Chrome DevTools Protocol (CDP) bridge for `<lynx-view>` elements.
 *
 * Importing this entrypoint exposes {@link LynxCDPSession}, {@link createCDPSession},
 * and {@link getCDPSession}, and augments the `<lynx-view>` custom element prototype
 * with `.cdp` and `.sendCDPCommand(...)` regardless of import order.
 *
 * @packageDocumentation
 */

import { LynxCDPSession } from './session.js';
import type { CDPMethodMap } from './types.js';

export { LynxCDPSession } from './session.js';
export {
  CDP_INSPECTOR_STYLE_ATTRIBUTE,
  CDP_OVERLAY_ATTRIBUTE,
  CDPProtocolError,
} from './types.js';
export type {
  BackendNode,
  BoxModel,
  CaptureScreenshotParams,
  CaptureScreenshotResult,
  CDPErrorObject,
  CDPEventMap,
  CDPEventMessage,
  CDPMethodMap,
  CDPNode,
  CDPRequestMessage,
  CDPResponseMessage,
  CreateStyleSheetParams,
  CreateStyleSheetResult,
  CSSComputedStyleProperty,
  CSSProperty,
  CSSRule,
  CSSStyle,
  DOMNodeResolver,
  GetBoxModelParams,
  GetBoxModelResult,
  GetComputedStyleForNodeParams,
  GetComputedStyleForNodeResult,
  GetDocumentParams,
  GetDocumentResult,
  GetMatchedStylesForNodeParams,
  GetMatchedStylesForNodeResult,
  GetNodeForLocationParams,
  GetNodeForLocationResult,
  HighlightConfig,
  HighlightNodeParams,
  InheritedStyleEntry,
  OverlayController,
  PseudoElementMatches,
  Quad,
  RGBA,
  RuleMatch,
  SelectorList,
  SelectorValue,
  SetStyleSheetTextParams,
  SetStyleSheetTextResult,
  SetStyleTextsParams,
  SetStyleTextsResult,
  ShadowRootType,
  ShorthandEntry,
  SourceRange,
  StyleDeclarationEdit,
  StyleSheetOrigin,
  Viewport,
} from './types.js';

const CDP_SESSION_SYMBOL = Symbol.for('lynx.web-core.cdp.session');
const LYNX_VIEW_TAG_NAME = 'lynx-view';
const augmentedClasses = new WeakSet<CustomElementConstructor>();

interface LynxViewWithCDPSession extends HTMLElement {
  [CDP_SESSION_SYMBOL]?: LynxCDPSession;
}

/**
 * Creates a new independent mocked CDP session attached to the given `<lynx-view>` element.
 *
 * @example
 * ```ts
 * import { createCDPSession } from '@lynx-js/web-core/cdp';
 *
 * const session = createCDPSession(lynxView);
 * await session.send('DOM.enable');
 * const { root } = await session.send('DOM.getDocument', { depth: -1, pierce: true });
 * ```
 */
export function createCDPSession(lynxView: HTMLElement): LynxCDPSession {
  return new LynxCDPSession(lynxView);
}

/**
 * Returns the default mocked CDP session attached to the given `<lynx-view>` element,
 * lazily creating and caching it on first access.
 *
 * @example
 * ```ts
 * import { getCDPSession } from '@lynx-js/web-core/cdp';
 *
 * const session = getCDPSession(lynxView);
 * const { root } = await session.send('DOM.getDocument');
 * ```
 */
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
  if (augmentedClasses.has(elementClass)) {
    return;
  }

  const proto = elementClass.prototype;
  if (!proto) {
    return;
  }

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

if (typeof customElements !== 'undefined') {
  const registeredLynxView = customElements.get(LYNX_VIEW_TAG_NAME);
  if (registeredLynxView) {
    augmentLynxViewClass(registeredLynxView);
  } else {
    const define = Reflect.get(
      customElements,
      'define',
    ) as CustomElementRegistry['define'];
    customElements.define = function(name, elementClass, options) {
      if (name === LYNX_VIEW_TAG_NAME) {
        augmentLynxViewClass(elementClass);
      }
      if (options === undefined) {
        Reflect.apply(define, this, [name, elementClass]);
      } else {
        Reflect.apply(define, this, [name, elementClass, options]);
      }
    };
    if (typeof customElements.whenDefined === 'function') {
      void customElements.whenDefined(LYNX_VIEW_TAG_NAME).then(
        augmentLynxViewClass,
      );
    }
  }
}

declare module '../client/mainthread/LynxView.js' {
  interface LynxViewElement {
    /**
     * Default mocked Chrome DevTools Protocol session attached to this `<lynx-view>`.
     * Available when `@lynx-js/web-core/cdp` is imported.
     */
    readonly cdp: LynxCDPSession;
    /**
     * Sends a mocked Chrome DevTools Protocol command to this `<lynx-view>`.
     * Available when `@lynx-js/web-core/cdp` is imported.
     */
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
