// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The page's end of the engine's Worker (`ts/engine-worker/index.ts`): starts
// the one Worker of the document and gives each card its place on the channel.
//
// The client entry starts the Worker before there is a view, so that the
// engine's module compiles beside the page's own. A card starts it when it is
// not there: where the entry could not, and after it failed to load.
//
// A card is a number in every message (`protocol.ts`). `EngineCard` makes the
// card in the Worker as it is constructed, and closes it with a message, which
// is not answered: what the Worker sent before it read that is dropped here.
// `request` waits for an answer. The card is asked nothing more once it has
// failed or is closed, and what was asked then ends without a value, as a call
// into it did nothing.
//
// The bytes of a font go to the Worker with the first card that names it
// (`fontAliases`); every later message has the alias alone.
//
// The Worker failed to load when its `error` event comes before its first
// message, since it sends one with its WebAssembly instance. That ends every
// card. A later `error` event is of code nothing could be tied to, and the
// browser has logged it.

import { type EngineFont, registerMissingFont } from './fonts.ts';
import type {
  CardMessage,
  CardRequests,
  EngineToMain,
  EngineToPage,
  MainToEngine,
  PageToEngine,
} from './protocol.ts';

interface EngineWorker {
  worker: Worker;
  cards: Map<number, EngineCard>;
  /** The aliases of the fonts the Worker has. */
  fonts: Set<string>;
}

let current: EngineWorker | undefined;
let opened = 0;

function start(): EngineWorker {
  const worker = new Worker(
    new URL('../engine-worker/index.js', import.meta.url),
    { type: 'module', name: 'lynx-engine' },
  );
  const started: EngineWorker = { worker, cards: new Map(), fonts: new Set() };
  let loaded = false;
  worker.addEventListener('message', ({ data }: MessageEvent<EngineToPage>) => {
    loaded = true;
    if ('missingFont' in data) {
      registerMissingFont(data.missingFont.alias, data.missingFont.bytes);
    } else started.cards.get(data.card)?.receive(data.message);
  });
  worker.addEventListener('error', () => {
    if (loaded) return;
    if (current === started) current = undefined;
    worker.terminate();
    const error = new Error('the engine\'s Worker failed to load');
    for (const card of [...started.cards.values()]) card.fail(error);
  });
  return started;
}

/** Starts the Worker ahead of any view; the client entry calls it once. */
export function startEngineWorker(): void {
  if (typeof Worker === 'undefined') return;
  try {
    current ??= start();
  } catch {
    // The card that needs it tries again and reports the failure.
  }
}

export class EngineCard {
  readonly #worker: EngineWorker;
  readonly #number: number;
  readonly #receive: (message: EngineToMain) => void;
  readonly #failed: (error: Error) => void;
  readonly #requests = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: unknown) => void }
  >();
  #asked = 0;
  #over = false;

  constructor(
    receive: (message: EngineToMain) => void,
    failed: (error: Error) => void,
  ) {
    this.#receive = receive;
    this.#failed = failed;
    current ??= start();
    this.#worker = current;
    opened += 1;
    this.#number = opened;
    this.#worker.cards.set(this.#number, this);
    this.#send({ type: 'open' });
  }

  post(message: MainToEngine): void {
    if (!this.#over) this.#send(message);
  }

  /** The aliases of `fonts`, once the Worker has their bytes. */
  fontAliases(fonts: readonly EngineFont[]): string[] {
    const { worker, fonts: sent } = this.#worker;
    return fonts.map((font) => {
      if (!this.#over && !sent.has(font.alias)) {
        sent.add(font.alias);
        worker.postMessage({ font } satisfies PageToEngine);
      }
      return font.alias;
    });
  }

  /** Makes one call into the card and answers what it answered, or rejects with what it threw. */
  request<Call extends keyof CardRequests>(
    call: Call,
    ...args: Parameters<CardRequests[Call]>
  ): Promise<Awaited<ReturnType<CardRequests[Call]>> | undefined> {
    if (this.#over) return Promise.resolve(undefined);
    this.#asked += 1;
    const id = this.#asked;
    return new Promise((resolve, reject) => {
      this.#send({ type: 'request', id, call, args });
      this.#requests.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
      });
    });
  }

  /** Takes a message of the Worker for this card. */
  receive(message: EngineToMain): void {
    if (this.#over) return;
    if (message.type !== 'answer') {
      if (message.type === 'error') this.#end();
      this.#receive(message);
      return;
    }
    const request = this.#requests.get(message.id);
    this.#requests.delete(message.id);
    if (message.failed) request?.reject(message.value);
    else request?.resolve(message.value);
  }

  fail(error: Error): void {
    this.#worker.cards.delete(this.#number);
    this.#end();
    this.#failed(error);
  }

  /** Ends the card in the Worker; a second call does nothing. */
  close(): void {
    if (!this.#worker.cards.delete(this.#number)) return;
    this.#end();
    this.#send({ type: 'close' });
  }

  #end(): void {
    this.#over = true;
    for (const { resolve } of this.#requests.values()) resolve(undefined);
    this.#requests.clear();
  }

  #send(message: CardMessage['message']): void {
    this.#worker.worker.postMessage(
      { card: this.#number, message } satisfies CardMessage,
    );
  }
}
