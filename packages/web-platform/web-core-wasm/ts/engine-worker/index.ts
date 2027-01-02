// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The engine's Worker, one per page: it holds the WebAssembly instance, every
// view's `Engine` and every view's main-thread script. The page keeps what needs
// the DOM (`ts/runtime/`).
//
// Goal: laying a card out and running its main-thread script never holds the
// page's thread, and a view costs an engine and a scope, not a thread.
//
// One channel serves all cards, the Worker's own: every message names its card
// by the number the page gave it, so the messages of all views have one order.
// `open` makes the card and `close` ends it; a message for a card that is not
// there is dropped, since the page may have sent it before it heard of an end.
// A font is every card's. A closed card stays until its background script has
// ended, for what that script asks of the page meanwhile.
// Neither thread ever waits for the other inside a call.
//
// The compile of the module starts as this file evaluates, which the client
// entry causes before there is a view.
//
// The Worker has one event for the rejections and one for the errors nothing
// caught, whichever card's code they come from. A card's own calls report what
// they throw where they are made, so what arrives here is what a promise or a
// callback of the Web API was left with. It is the card's when only one is
// open. Otherwise nothing says whose it is, and the browser writes it to the
// console, as it does without a listener. What a closed card's code gets for
// calling its engine is dropped.

import type { EngineToPage, PageToEngine } from '../runtime/protocol.js';
import { Card, CLOSED } from './card.js';
import { addPageFont } from './fonts.js';
import { FrameClock } from './frame-clock.js';
import { engineInstance } from './instance.js';

const scope = self as unknown as DedicatedWorkerGlobalScope;
const send: (message: EngineToPage, transfer: Transferable[]) => void = scope
  .postMessage.bind(scope);

const frames = new FrameClock();
const cards = new Map<number, Card>();
/** The closed cards whose background script has not ended. */
const ending = new Map<number, Card>();
let markupEncoder:
  | Promise<typeof import('@lynx-js/web-core/encode')>
  | undefined;

function loadMarkupEncoder(): Promise<
  typeof import('@lynx-js/web-core/encode')
> {
  return (markupEncoder ??= import(
    /* webpackChunkName: "web-core-markup-encoder" */
    /* webpackMode: "lazy" */
    /* webpackFetchPriority: "low" */
    /* webpackPrefetch: false */
    /* webpackPreload: false */
    '@lynx-js/web-core/encode'
  ));
}

async function compileXml(id: number, source: string): Promise<void> {
  try {
    const { encodeLynxXML } = await loadMarkupEncoder();
    const compiled = encodeLynxXML(source);
    if (!compiled.success) {
      send({ compiledXml: id, error: compiled.message }, []);
      return;
    }
    const bytes = Uint8Array.from(compiled.buffer);
    send({ compiledXml: id, bytes }, [bytes.buffer]);
  } catch (error) {
    send(
      {
        compiledXml: id,
        error: error instanceof Error ? error.message : String(error),
      },
      [],
    );
  }
}

scope.addEventListener(
  'message',
  ({ data }: MessageEvent<PageToEngine>) => {
    if ('font' in data) {
      addPageFont(data.font);
      return;
    }
    if ('compileXml' in data) {
      void compileXml(data.compileXml, data.source);
      return;
    }
    const { card, message } = data;
    switch (message.type) {
      case 'open':
        cards.set(
          card,
          new Card(frames, (answer, transfer) => {
            send({ card, message: answer }, transfer);
          }),
        );
        return;
      case 'close': {
        const closing = cards.get(card);
        cards.delete(card);
        if (closing === undefined) return;
        ending.set(card, closing);
        void closing.close().then(() => ending.delete(card));
        return;
      }
      default:
        (cards.get(card) ?? ending.get(card))?.receive(message);
    }
  },
);

function uncaught(event: Event, error: unknown): void {
  if (error === CLOSED) event.preventDefault();
  else if (cards.size === 1) {
    event.preventDefault();
    for (const card of cards.values()) card.scriptError(error);
  }
}

scope.addEventListener('unhandledrejection', (event) => {
  uncaught(event, event.reason);
});
scope.addEventListener('error', (event) => {
  uncaught(event, event.error ?? event.message);
});

// Its failure is reported by the cards that need an instance.
engineInstance().then(() => {
  send({ loaded: true }, []);
}, () => undefined);
