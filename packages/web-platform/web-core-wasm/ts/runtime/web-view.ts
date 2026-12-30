// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Derived from `packages/web-platform/web-elements`,
// `src/elements/XWebView/XWebView.ts` and `XWebViewAttribute.ts`.
//
// The `x-webview` of a card: the `<iframe>` that is the element of the
// node's box, and what a card can tell and ask it. The engine has no
// component for the tag and lays it out as a plain box. No custom element is
// needed: what web-elements does in `connectedCallback` is done here when
// the node is created, before the frame can load anything.
//
// Engine to main thread: the node's `Create` (kind `WebView`), whose
// `<iframe>` the constructor is given; its `src` and `html` as `SetParameter`
// (`parameterChanged`), in the flush that creates it before its insertion;
// `Destroy` (`dispose`). Moving the node reloads the frame, as it does in
// web-core.
// Main thread to engine: `report`, an event of the node with a detail the
// engine never reads (`EventMessage` with `facts` of kind `cloned`).
// web-elements fires each under two names (`load` and `bindload`), so both are
// reported; the caller drops a name nobody listens for.
// A UI method: `methods` (`main-thread-methods.ts`), before the methods every
// element has.

import type { MethodsOf } from './main-thread-methods.js';

/** Reports a component event of the node the object belongs to. */
export type ReportEvent = (
  name: string,
  detail: Record<string, unknown>,
  bubbles: boolean,
) => void;

export class WebView {
  readonly methods: MethodsOf<'web-view'>;
  readonly #element: HTMLIFrameElement;
  readonly #report: ReportEvent;
  readonly #window: Window;
  /** Whether the frame was ever given a page: the blank one it starts with is no load. */
  #given = false;

  constructor(element: HTMLIFrameElement, report: ReportEvent) {
    this.#element = element;
    this.#report = report;
    this.#window = element.ownerDocument.defaultView!;
    this.methods = {
      reload: () => {
        // Setting it to itself navigates again.
        element.src = element.src;
      },
    };
    element.addEventListener('load', () => {
      if (this.#given) this.#both('load', { url: element.src });
    }, { passive: true });
    element.addEventListener(
      'error',
      (event) =>
        this.#both('error', {
          errorMsg: (event as Partial<ErrorEvent>).message || 'unknown error',
        }),
      { passive: true },
    );
    this.#window.addEventListener('message', this.#message, { passive: true });
  }

  parameterChanged(name: string, value: string | null): void {
    const attribute = name === 'html'
      ? 'srcdoc'
      : name === 'src'
      ? 'src'
      : undefined;
    if (attribute === undefined) return;
    // web-elements reads the text `false` as no attribute.
    if (value === null || value === 'false') {
      this.#element.removeAttribute(attribute);
    } else {
      this.#given = true;
      this.#element.setAttribute(attribute, value);
    }
  }

  dispose(): void {
    this.#window.removeEventListener('message', this.#message);
  }

  #both(name: string, detail: Record<string, unknown>): void {
    this.#report(name, detail, true);
    this.#report(`bind${name}`, detail, true);
  }

  readonly #message = (event: MessageEvent<unknown>): void => {
    // A frame outside the document has no window, and neither has a synthetic event.
    if (event.source === null || event.source !== this.#element.contentWindow) {
      return;
    }
    this.#report('message', { msg: event.data, data: event.data }, true);
    this.#report('bindmessage', { msg: event.data }, true);
  };
}
