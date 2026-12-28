// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Ends a card of this Worker when the page says so on the Worker itself.
//
// A card is ended by web-core's `dispose` call on the card's channel, whose
// other end is in the engine's Worker of the card's page. A frame that is
// removed or navigates takes that Worker with it, while a Worker several frames
// share goes on (`ts/runtime/page-worker-group.ts`), and only what the page
// itself posts inside `pagehide` is sure to arrive. So the page names each card
// in its start message and posts `EndCardMessage` here.
//
// web-core's handler has no other way in than the card's channel. So this
// module keeps the end of the channel each start message brings and dispatches
// the `dispose` call on it as a message, without a return id: nobody is there to
// be answered. Only a card that was told to run is ended, as web-core does.
//
// web-core takes every message on the Worker for a start message, so an
// `EndCardMessage` must not reach it: this module is imported first, and so its
// listeners run first. In a `SharedWorker` the messages come on a port for each
// card.
//
// A card is forgotten as it ends, or when the other end of its channel is gone.

import {
  BackgroundThreadStartEndpoint,
  disposeEndpoint,
} from '@lynx-js/web-core/endpoints';

import type {
  CardStartMessage,
  EndCardMessage,
} from '../shared/background-end.ts';

interface RunningCard {
  port: MessagePort;
  running: boolean;
}

const cards = new Map<string, RunningCard>();

function keep(id: string, port: MessagePort): void {
  const card: RunningCard = { port, running: false };
  cards.set(id, card);
  port.addEventListener(
    'message',
    ({ data }: MessageEvent<{ name?: string }>) => {
      if (data.name === BackgroundThreadStartEndpoint.name) card.running = true;
      else if (data.name === disposeEndpoint.name) cards.delete(id);
    },
  );
  port.addEventListener('close', () => {
    cards.delete(id);
  });
}

function end(id: string): void {
  const card = cards.get(id);
  cards.delete(id);
  if (card?.running !== true) return;
  const data = { name: disposeEndpoint.name, data: [], sync: false };
  card.port.dispatchEvent(new MessageEvent('message', { data }));
}

/** Hears the page's messages on `target`, the Worker or a card's port to it. */
function hear(target: EventTarget): void {
  target.addEventListener('message', (event) => {
    const { data } = event as MessageEvent<
      CardStartMessage | EndCardMessage | string
    >;
    if (typeof data === 'string') return;
    if ('endCard' in data) {
      event.stopImmediatePropagation();
      end(data.endCard);
    } else keep(data.card, data.mainThreadMessagePort);
  });
}

hear(globalThis);
globalThis.addEventListener('connect', (event) => {
  const [port] = (event as MessageEvent).ports;
  if (port !== undefined) hear(port);
});
