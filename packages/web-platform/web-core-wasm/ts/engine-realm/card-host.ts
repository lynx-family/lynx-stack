// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What the engine's Worker gives the program of one card, and what the program
// gives back. Types alone.
//
// The build wraps the program (`ts/engine-realm/index.ts`) in one function,
// `createCard`, whose parameters are the names `globalThis` and `cardHost`
// (`scripts/build-programs.ts`). A call evaluates the whole program anew, so
// what its modules keep is one card's, and what they write on `globalThis` is
// written on the card's scope (`ts/engine-worker/scope.ts`).
//
// The program's own bare names, `performance` or `structuredClone`, are the
// Worker's. What must end with the card comes from `cardHost` instead: the
// timers, the frames, the queued tasks, the engine and the channel to the page.

import type { Engine, FontFile } from '../engine/web_core_wasm.js';
import type { EngineToMain, MainToEngine } from '../runtime/protocol.ts';

/** The functions of the Worker a card's program schedules with; none of what they were given runs once the card is closed. */
export interface Natives {
  setTimeout(handler: () => void, delay: number): number;
  setInterval(handler: () => void, delay: number): number;
  /** Clears a timer of either kind. */
  clearTimeout(id: number): void;
  requestAnimationFrame(callback: (time: number) => void): number;
  cancelAnimationFrame(id: number): void;
  /** Runs `task` in a later task, with no timer clamp. */
  queueTask(task: () => void): void;
  console: Console;
}

export interface CardHost {
  natives: Natives;
  /** Sends the page a message of this card. */
  post(message: EngineToMain): void;
  /** The card's engine, asked for once, at `start`. The Worker frees it. */
  createEngine(
    width: number,
    height: number,
    snapRatio: number,
    autoHeight: boolean,
  ): Promise<Engine>;
  /** A copy of a font's bytes in the memory of the card's engine, which the caller frees once it is registered. */
  fontFile(bytes: ArrayBuffer): FontFile;
  /** `Engine.checkFinish`, the one function of the glue that needs no engine. */
  checkFinish(duration: number, iterations: number): string | undefined;
  /** What a call of the engine throws once the card is closed, which nobody reports. */
  closed: Error;
}

export interface CardProgram {
  receive(message: MainToEngine): void;
  /** Reports what the card's script threw and nothing caught; the card goes on. */
  scriptError(error: unknown): void;
  /** Ends the card with an error of the engine. */
  fail(error: unknown): void;
  /** Runs the script's own disposal and stops the program. */
  dispose(): void;
}

export type CreateCard = (
  globalThis: object,
  cardHost: CardHost,
) => CardProgram;
