// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The page's part in a card's background thread (BTS): the card's place in
// web-core's Worker, which runs the card's app code on `@lynx-js/lynx-core`.
//
// The page owns the Worker, and only it can post it the message that starts a
// card, which carries what the element gives the background script. Everything
// after that is between the card's two scripts: the channel's other end goes to
// the engine's Worker with the card's start
// (`ts/engine-worker/background-thread.ts`), and no call of either passes here.
//
// The engine's Worker also ends the card, before the page leaves the Worker. A
// frame that goes away takes the engine's Worker with it, so it posts the end
// itself, inside `pagehide` (`ts/background/end-card.ts`).
//
// The decode worker made a blob URL of every background script. They belong to
// the view, which revokes them as it leaves the Worker.

import type {
  Cloneable,
  WorkerStartMessage,
} from '@lynx-js/web-core/endpoints';

import type {
  CardStartMessage,
  EndCardMessage,
} from '../shared/background-end.ts';
import type { BackgroundWorker } from './background-worker.ts';
import type { LoadedBundle, StartBackgroundMessage } from './protocol.ts';

/** What the element gives its card's background thread. */
export type BackgroundInit =
  & Pick<
    WorkerStartMessage,
    | 'entryTemplateUrl'
    | 'globalProps'
    | 'nativeModulesMap'
    | 'napiModulesMap'
    | 'isProfiling'
  >
  & {
    nativeModulesInitData:
      | WorkerStartMessage['nativeModulesInitData']
      | undefined;
  };

/** What the card's bundle gives it. */
export type BackgroundBundle = Pick<
  WorkerStartMessage,
  'cardType' | 'customSections'
>;

export class BackgroundThread {
  readonly #worker: BackgroundWorker;
  readonly #init: BackgroundInit;
  readonly #channel = new MessageChannel();
  /** The card's name in the Worker. `crypto.randomUUID` needs a secure context. */
  readonly #card = crypto.getRandomValues(new Uint32Array(4)).join('-');
  #bundle: BackgroundBundle | undefined;
  #started = false;
  #left = false;
  readonly #urls: string[] = [];

  constructor(worker: BackgroundWorker, init: BackgroundInit) {
    this.#worker = worker;
    this.#init = init;
  }

  /** The end of the channel that is the engine's Worker's. */
  get port(): MessagePort {
    return this.#channel.port1;
  }

  /** Whether the Worker has the card, so that its end is waited for. */
  get started(): boolean {
    return this.#started;
  }

  /** Gives what `start` needs of the bundle; before it. */
  prepare(bundle: BackgroundBundle): void {
    this.#bundle = bundle;
  }

  /** Takes over the blob URLs of `manifest`, which are revoked with the view, or now if it is gone. */
  own(manifest: LoadedBundle['manifest']): void {
    this.#urls.push(...Object.values(manifest));
    if (this.#left) this.#revoke();
  }

  start({ initData, systemInfo }: StartBackgroundMessage): void {
    if (this.#bundle === undefined || this.#left) return;
    const { nativeModulesInitData, ...init } = this.#init;
    const { port2 } = this.#channel;
    const message: CardStartMessage = {
      ...init,
      ...(nativeModulesInitData && { nativeModulesInitData }),
      ...this.#bundle,
      card: this.#card,
      mainThreadMessagePort: port2,
      systemInfo,
      initData: initData as Cloneable,
    };
    this.#bundle = undefined;
    this.#worker.receiver.postMessage(message, [port2]);
    this.#started = true;
  }

  /** Ends the card and leaves at once, for a frame that is going away: whatever is posted must be posted in this call. */
  hide(): void {
    if (this.#started && !this.#left) {
      const message: EndCardMessage = { endCard: this.#card };
      this.#worker.receiver.postMessage(message);
    }
    this.leave();
  }

  /** Leaves the Worker without a word to the card. */
  leave(): void {
    if (this.#left) return;
    this.#left = true;
    this.#worker.leave();
    if (!this.#started) this.#channel.port2.close();
    this.#revoke();
  }

  #revoke(): void {
    for (const url of this.#urls.splice(0)) URL.revokeObjectURL(url);
  }
}
