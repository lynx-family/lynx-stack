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
// entry causes before there is a view. The sample of `warm-up.ts` runs once the
// first instance is there, unless a card is waiting for it.
//
// The Worker has one event for the rejections and one for the errors nothing
// caught, whichever card's code they come from. A card's own calls report what
// they throw where they are made, so what arrives here is what a promise or a
// callback of the Web API was left with. It is the card's when only one is
// open. Otherwise nothing says whose it is, and the browser writes it to the
// console, as it does without a listener. What a closed card's code gets for
// calling its engine is dropped.

import type { EngineToPage, PageToEngine } from '../runtime/protocol.ts';
import { Card, CLOSED } from './card.ts';
import { FrameClock } from './frame-clock.ts';
import { addFont, engineInstance } from './instance.ts';
import { warmUp } from './warm-up.ts';

const scope = self as unknown as DedicatedWorkerGlobalScope;
const send: (message: EngineToPage, transfer: Transferable[]) => void = scope
  .postMessage.bind(scope);

const frames = new FrameClock();
const cards = new Map<number, Card>();
/** The closed cards whose background script has not ended. */
const ending = new Map<number, Card>();

scope.addEventListener(
  'message',
  ({ data }: MessageEvent<PageToEngine>) => {
    if ('font' in data) {
      addFont(data.font);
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
engineInstance().then((instance) => {
  if (cards.size === 0) warmUp(instance);
}, () => undefined);
