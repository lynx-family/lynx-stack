// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The realm a view's main-thread script runs in: the window of a hidden,
// sandboxed `<iframe>` in the view's shadow root, as web-core makes one for its
// main-thread script (`createIFrameRealm.ts` upstream).
//
// Goal: each card has globals of its own on the page's thread. The built-ins
// write theirs over `setTimeout` and others, which the page's own window must
// keep. The engine is not the realm's: it is an `Engine` of the page's one
// WebAssembly instance (`engine-instance.ts`), which the program asks for when
// its card starts and calls from the frame.
//
// The frame's document is one `<script>`, the engine's program
// (`dist/engine-realm/index.js`, a classic script), so the frame's `load` event
// says both that the document is there and that the program has run, or could
// not be loaded. The program leaves one function on its global (`ConnectEngine`
// in `protocol.ts`), which is taken off it before any card code runs.
//
// The `<script>` carries the nonce of the page's scripts, read as web-core
// reads it. The frame's document has the page's Content-Security-Policy, so the
// program needs it where the page's own scripts do, and compiles the card's
// code by it (`ts/engine-realm/compile.ts`).
//
// Removing the view from the document ends the frame at once, before the
// element's `disconnectedCallback` runs: its timers, frames and ports are gone,
// and no event is dispatched to a function of its realm. Only plain calls into
// it still work. So the program gets functions of the page (`EnginePage`), and
// the page calls the card's disposal (`RealmCalls.dispose`), which needs nothing
// but calls. The engine is the page's and
// outlives the frame, so `close` frees it. The instance calls `close` at every
// end of a view, and nothing enters the program after it.

import type { Engine } from '../engine/web_core_wasm.js';
import type { BackgroundCalls } from '../shared/background-calls.ts';
import { type EngineInstance, engineInstance } from './engine-instance.ts';
import { deliverInMicrotasks } from './microtask-delivery.ts';
import type {
  ConnectEngine,
  EnginePage,
  EngineToMain,
  MainToEngine,
  RealmCalls,
} from './protocol.ts';

const PROGRAM = new URL('../engine-realm/index.js', import.meta.url).href;

function frameDocument(): string {
  const script = document.createElement('script');
  script.src = PROGRAM;
  const nonce = document.querySelector<HTMLScriptElement>('script[nonce]')
    ?.nonce;
  if (nonce) script.setAttribute('nonce', nonce);
  return `<!DOCTYPE html>${script.outerHTML}`;
}

export class EngineRealm {
  readonly #frame = document.createElement('iframe');
  #deliver: ((message: MainToEngine) => void) | undefined;
  #calls: RealmCalls | undefined;
  #instance: EngineInstance | undefined;
  #engine: Engine | undefined;
  #closed = false;
  /** Settles once the program runs and the page has an instance of the engine. */
  readonly ready: Promise<void>;

  constructor(
    parent: Node,
    receive: (message: EngineToMain) => void,
    mainThreadModule: EnginePage['mainThreadModule'],
    background: BackgroundCalls,
    replaceStyleSheet: EnginePage['replaceStyleSheet'],
  ) {
    const frame = this.#frame;
    frame.style.display = 'none';
    frame.setAttribute('sandbox', 'allow-same-origin allow-scripts');
    frame.srcdoc = frameDocument();
    const connected = new Promise<ConnectEngine>((resolve, reject) => {
      frame.addEventListener('load', () => {
        const scope = frame.contentWindow as unknown as {
          connectEngine?: ConnectEngine;
        };
        const { connectEngine } = scope;
        delete scope.connectEngine;
        if (connectEngine === undefined) {
          reject(new Error(`the engine's program failed to load: ${PROGRAM}`));
        } else resolve(connectEngine);
      }, { once: true });
    });
    parent.appendChild(frame);
    this.ready = Promise.all([connected, engineInstance()]).then(
      ([connect]) => {
        const { receive: handle, calls } = connect({
          post: deliverInMicrotasks(receive),
          background,
          mainThreadModule,
          replaceStyleSheet,
          createEngine: (...viewport) => {
            if (this.#engine !== undefined) {
              throw new Error('the engine was started twice');
            }
            this.#engine = this.#running().createEngine(...viewport);
            return this.#engine;
          },
          fontFile: (bytes) => this.#running().fontFile(bytes),
          checkFinish: (duration, iterations) =>
            this.#running().checkFinish(duration, iterations),
        });
        this.#calls = calls;
        this.#deliver = deliverInMicrotasks((message: MainToEngine) => {
          if (!this.#closed) handle(message);
        });
      },
    );
  }

  /** Takes the instance the card will run on; a view does it as the last thing before `start`, since one may have been retired while it loaded. */
  async takeInstance(): Promise<void> {
    this.#instance = await engineInstance();
  }

  #running(): EngineInstance {
    if (this.#instance === undefined || this.#closed) {
      throw new Error('the view has no engine');
    }
    return this.#instance;
  }

  /** The realm's functions; none before `ready` and after `close`. */
  get calls(): RealmCalls | undefined {
    return this.#calls;
  }

  /** The card's engine; none before the card started and after `close`. */
  get engine(): Engine | undefined {
    return this.#engine;
  }

  post(message: MainToEngine): void {
    this.#deliver?.(message);
  }

  /** Removes the frame and frees the engine; a second call does nothing. */
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#deliver = undefined;
    this.#calls = undefined;
    this.#frame.remove();
    if (this.#engine !== undefined) this.#instance?.free(this.#engine);
    this.#engine = undefined;
  }
}
