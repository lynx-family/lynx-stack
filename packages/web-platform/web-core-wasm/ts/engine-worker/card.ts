// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// One card in the engine's Worker: its scope, its program
// (`ts/engine-realm/`), its engine and what it waits for, from the page's
// `open` to its `close`.
//
// The engine belongs to the Worker's WebAssembly instance (`instance.ts`) and
// is freed here, once, when the card is closed. A closed card sends nothing:
// the page has forgotten it.
//
// What a script throws is any value. One the page's thread can be given is
// posted as it is, and another as an error with the same text.

import { createCard } from 'web-core-wasm:card';

import type { Engine } from '../engine/web_core_wasm.js';
import type { CardProgram } from '../engine-realm/card-host.ts';
import type { EngineToMain, MainToEngine } from '../runtime/protocol.ts';
import { describe } from '../shared/describe.ts';
import type { FrameClock } from './frame-clock.ts';
import { type EngineInstance, engineInstance } from './instance.ts';
import { CardNatives } from './natives.ts';
import { createScope } from './scope.ts';

/** What the engine of a closed card answers a call with. */
export const CLOSED: Error = new Error('the card is closed');

type Send = (message: EngineToMain, transfer: Transferable[]) => void;

function transferOf(message: EngineToMain): Transferable[] {
  return message.type === 'flush' ? [message.buffer] : [];
}

/** `message` with its thrown value replaced by a description. */
function described(message: EngineToMain): EngineToMain | undefined {
  if (
    message.type !== 'scriptError'
    && !(message.type === 'answer' && message.failed)
  ) return undefined;
  const thrown = message.type === 'answer' ? message.value : message.error;
  const { message: text, stack } = describe(thrown);
  const error = new Error(text);
  if (stack !== undefined) error.stack = stack;
  return message.type === 'answer'
    ? { ...message, value: error }
    : { ...message, error };
}

export class Card {
  readonly #send: Send;
  readonly #natives: CardNatives;
  readonly #program: CardProgram;
  #instance: EngineInstance | undefined;
  #engine: Engine | undefined;
  #closed = false;

  constructor(frames: FrameClock, send: Send) {
    this.#send = send;
    this.#natives = new CardNatives(frames, (error) => {
      this.#program.fail(error);
    });
    this.#program = createCard(createScope(this.#natives), {
      natives: this.#natives,
      post: (message) => {
        this.#post(message);
      },
      createEngine: async (...viewport) => {
        const instance = await engineInstance();
        if (this.#closed) throw CLOSED;
        this.#instance = instance;
        this.#engine = instance.createEngine(...viewport);
        return this.#engine;
      },
      fontFile: (alias) => this.#running().fontFile(alias),
      checkFinish: (duration, iterations) =>
        this.#running().checkFinish(duration, iterations),
      closed: CLOSED,
    });
  }

  receive(message: MainToEngine): void {
    try {
      this.#program.receive(message);
    } catch (error) {
      this.#program.fail(error);
    }
  }

  scriptError(error: unknown): void {
    this.#program.scriptError(error);
  }

  close(): void {
    try {
      this.#program.dispose();
    } catch (error) {
      console.error(error);
    }
    this.#closed = true;
    this.#natives.end();
    if (this.#engine !== undefined) this.#instance?.free(this.#engine);
    this.#engine = undefined;
  }

  #running(): EngineInstance {
    if (this.#closed || this.#instance === undefined) throw CLOSED;
    return this.#instance;
  }

  #post(message: EngineToMain): void {
    if (this.#closed) return;
    try {
      this.#send(message, transferOf(message));
    } catch (error) {
      const other = described(message);
      if (other === undefined) throw error;
      this.#send(other, []);
    }
  }
}
