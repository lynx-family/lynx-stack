// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// One card in the engine's Worker, from the page's `open` to its `close`: its
// scope, its program (`ts/engine-realm/`), its engine and what it waits for, and,
// once `start` has come, what it has outside its program: the channel to its
// background thread, its containers, the hot update of its styles and the page's
// modules.
//
// The engine belongs to the Worker's WebAssembly instance (`instance.ts`) and
// is freed here, once, when the card is closed. The program of a closed card
// sends nothing: the page has forgotten it. The background script is told to end
// then, and what it asks until it has is still passed on. The page hears of its
// end, since it owns that script's Worker.
//
// A card whose engine failed runs no more of its main-thread script, but its
// background script goes on, and what that asks of the page is answered.
//
// What a script throws is any value (`ts/shared/describe.ts`).

import type { Engine } from '../engine/web_core_wasm.js';
import type { CardProgram } from '../engine-realm/card-host.js';
import { createCard } from '../engine-realm/index.js';
import type {
  EngineToMain,
  MainToEngine,
  PageAnswerMessage,
  PageRequests,
  StartMessage,
} from '../runtime/protocol.js';
import { describedError } from '../shared/describe.js';
import { toMessageTime } from '../shared/message-time.js';
import { registerHandlers } from './background-handlers.js';
import { BackgroundThread } from './background-thread.js';
import { Containers } from './containers.js';
import { EntryStyle } from './entry-style.js';
import { CardFonts, pageFontsSettled } from './fonts.js';
import type { FrameClock } from './frame-clock.js';
import type { Inspector } from './inspector.js';
import { type EngineInstance, engineInstance } from './instance.js';
import { MainThreadModules } from './main-thread-modules.js';
import { CardNatives } from './natives.js';
import { createScope } from './scope.js';

/** What the engine of a closed card answers a call with. */
export const CLOSED: Error = new Error('the card is closed');

/** The last press that scrolled something or stopped it: a press is the page's, and frames share it. The page counts from 1. */
let scrolledPress = 0;

type Send = (message: EngineToMain, transfer: Transferable[]) => void;

function transferOf(message: EngineToMain): Transferable[] {
  if (message.type === 'flush') return [message.buffer];
  // The bytes of a hot update, which are of no use here.
  return message.type === 'pageRequest' && message.call === 'decodeBundle'
    ? [(message.args[0] as Uint8Array<ArrayBuffer>).buffer]
    : [];
}

/** `message` with its thrown value replaced by a description. */
function described(message: EngineToMain): EngineToMain | undefined {
  switch (message.type) {
    case 'scriptError':
    case 'moduleFailed':
      return { ...message, error: describedError(message.error) };
    case 'answer':
      return message.failed
        ? { ...message, value: describedError(message.value) }
        : undefined;
    default:
      return undefined;
  }
}

/** What `start` brings. */
interface Started {
  background: BackgroundThread;
  containers: Containers;
  entryStyle: EntryStyle;
  modulesLoaded: Promise<void>;
}

export class Card {
  readonly #send: Send;
  readonly #natives: CardNatives;
  readonly #program: CardProgram;
  readonly #modules: MainThreadModules;
  readonly #fonts = new CardFonts((family) => {
    this.#program.fontsChanged(family);
  });
  /** The document's base URL, which `start` brings before any code of the card runs. */
  #baseUrl = '';
  #started: Started | undefined;
  /** What the page has not answered yet, by the number it was asked under. */
  readonly #asked = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: unknown) => void }
  >();
  #nextAsked = 1;
  #instance: EngineInstance | undefined;
  #engine: Engine | undefined;
  #inspector: Inspector | undefined;
  /** The import of the inspector, while it is under way. */
  #inspectorLoads: Promise<void> | undefined;
  #closed = false;

  constructor(frames: FrameClock, send: Send) {
    this.#send = send;
    this.#natives = new CardNatives(frames, (error) => {
      this.#program.fail(error);
    });
    this.#modules = new MainThreadModules((message) => {
      this.#post(message);
    });
    const scope = createScope(() => this.#baseUrl);
    this.#program = createCard(scope, {
      natives: this.#natives,
      post: (message) => {
        this.#post(message);
      },
      createEngine: async (
        width,
        height,
        snapRatio,
        autoHeight,
        hostFontFamily,
        defaultDisplayLinear,
        defaultOverflowVisible,
        enableCssSelector,
        enableCssInheritance,
      ) => {
        const instance = await engineInstance();
        if (this.#closed) throw CLOSED;
        this.#instance = instance;
        this.#engine = instance.createEngine(
          width,
          height,
          snapRatio,
          autoHeight,
          this.#fonts,
          hostFontFamily,
          defaultDisplayLinear,
          defaultOverflowVisible,
          enableCssSelector,
          enableCssInheritance,
        );
        return this.#engine;
      },
      pageFontsSettled,
      pressScrolled: (press) => {
        scrolledPress = Math.max(scrolledPress, press);
      },
      scrolledPress: () => scrolledPress,
      checkFinish: (duration, iterations) =>
        this.#running().checkFinish(duration, iterations),
      background: () => this.#afterStart().background,
      registerContainer: (url) => this.#afterStart().containers.register(url),
      replaceStyleSheet: (bundle, entry) => {
        this.#afterStart().entryStyle.replace(bundle, entry);
      },
      modulesLoaded: () => this.#afterStart().modulesLoaded,
      mainThreadModule: (name) => this.#modules.get(name),
      inspect: (host, call, args) => this.#inspector!.answer(host, call, args),
      closed: CLOSED,
    });
  }

  receive(message: MainToEngine): void {
    switch (message.type) {
      case 'pageAnswer':
        this.#answered(message);
        return;
      // Ahead of the answer to the call it is sent from.
      case 'napiDispatch':
        this.#afterStart().background.dispatchNapiModule(message.data);
        return;
    }
    if (this.#closed) return;
    if (message.type === 'mainThreadModules') {
      void this.#modules.set(message.modules);
      return;
    }
    if (message.type === 'request' && this.#inspector === undefined) {
      this.#loadInspector().then(
        () => {
          this.receive(message);
        },
        (error: unknown) => {
          this.#post({
            type: 'answer',
            id: message.id,
            failed: true,
            value: error,
          });
        },
      );
      return;
    }
    try {
      if (message.type === 'start') this.#start(message);
      this.#program.receive(message);
    } catch (error) {
      this.#program.fail(error);
    }
  }

  scriptError(error: unknown): void {
    this.#program.scriptError(error);
  }

  /** Ends the card; settles when its background script has ended too. */
  async close(): Promise<void> {
    try {
      this.#program.dispose();
    } catch (error) {
      console.error(error);
    }
    this.#closed = true;
    this.#natives.end();
    this.#fonts.close();
    if (this.#engine !== undefined) this.#instance?.free(this.#engine);
    this.#engine = undefined;
    await this.#started?.background.end();
    this.#send({ type: 'backgroundEnded' }, []);
  }

  /** Imports the inspector, which every request of the page is for. The requests that wait for it keep their order. */
  #loadInspector(): Promise<void> {
    this.#inspectorLoads ??= import(
      /* webpackChunkName: "web-core-wasm-inspector" */ './inspector.js'
    ).then(
      ({ Inspector }) => {
        this.#inspector = new Inspector();
      },
    ).finally(() => {
      this.#inspectorLoads = undefined;
    });
    return this.#inspectorLoads;
  }

  #start(message: StartMessage): void {
    this.#baseUrl = message.baseUrl;
    const request: CardProgram['request'] = (call, ...args) =>
      this.#program.request(call, ...args);
    const background = new BackgroundThread({
      url: message.url,
      manifest: message.manifest,
      port: message.background,
      start: (start) => {
        this.#post(start);
      },
      registerHandlers: (rpc) => {
        registerHandlers(rpc, {
          request,
          ask: this.#ask,
          tell: (call, ...args) => {
            this.#request(undefined, call, args);
          },
          frame: () =>
            new Promise((resolve) => {
              this.#natives.requestAnimationFrame((time) => {
                resolve(toMessageTime(time));
              });
            }),
          containers,
        });
      },
    });
    const containers = new Containers({
      baseUrl: message.baseUrl,
      load: (url) => this.#ask('loadBundle', url),
      request,
      background,
    });
    containers.adopt(message.cardUrl, message.manifest);
    this.#started = {
      background,
      containers,
      entryStyle: new EntryStyle(message, {
        decode: (bytes) => this.#ask('decodeBundle', bytes),
        request,
      }),
      modulesLoaded: this.#modules.set(message.mainThreadModules),
    };
  }

  #afterStart(): Started {
    if (this.#started === undefined) {
      throw new Error('the card called its host before start');
    }
    return this.#started;
  }

  #running(): EngineInstance {
    if (this.#closed || this.#instance === undefined) throw CLOSED;
    return this.#instance;
  }

  readonly #ask = <Call extends keyof PageRequests>(
    call: Call,
    ...args: Parameters<PageRequests[Call]>
  ): Promise<ReturnType<PageRequests[Call]>> => {
    const id = this.#nextAsked;
    this.#nextAsked += 1;
    return new Promise((resolve, reject) => {
      this.#request(id, call, args);
      this.#asked.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
      });
    });
  };

  #answered({ id, failed, value }: PageAnswerMessage): void {
    const asked = this.#asked.get(id);
    this.#asked.delete(id);
    if (failed) asked?.reject(value);
    else asked?.resolve(value);
  }

  /** Asks the page, also for the background script of a closed card. */
  #request(
    id: number | undefined,
    call: keyof PageRequests,
    args: unknown[],
  ): void {
    const message: EngineToMain = { type: 'pageRequest', id, call, args };
    this.#send(message, transferOf(message));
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
