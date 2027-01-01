// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The program of the engine's Worker (`ts/engine-worker/index.ts`) for a test in
// Node: with the real WebAssembly module, the real program of a card, and the
// test in the place of the page. The two sides speak over a `MessageChannel`, so
// a message is cloned and arrives a task later, as one of a Worker does. The test
// is in the place of a card's background script as well, at the other end of the
// channel `start` brings (`PageCard.background`).
//
// The program runs in the test's own realm. `self` is an event target of the
// harness with the few members of a Worker's global the program reads. Text is
// measured as `engine.ts` says, by a canvas that only counts, and a frame is a
// timer. The rejections and the exceptions nothing caught in Node's process become
// the `unhandledrejection` and `error` events of a Worker; what no listener
// prevents, which a browser writes on its console, is kept in `uncaught`.
//
// The sources name the glue and the module by the URLs of the files `pnpm turbo
// build` leaves in `binary/engine/`. The module is given through `fetch`. A hook of
// Node's module loader gives each program the glue as a module of its own.
//
// `start` evaluates the program anew, with a WebAssembly instance of its own. One
// runs at a time.

import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';

import { encodeLynxXML } from '@lynx-js/web-core/encode';
import {
  BackgroundThreadStartEndpoint,
  disposeEndpoint,
  updateBTSChunkEndpoint,
} from '@lynx-js/web-core/endpoints';
import { Rpc } from '@lynx-js/web-worker-rpc';
import { expect, rstest } from '@rstest/core';

import type { Engine } from '../../ts/engine/web_core_wasm.js';
import type {
  EngineToMain,
  EngineToPage,
  MainToEngine,
  PageRequestMessage,
  PageToEngine,
  StartMessage,
  Viewport,
} from '../../ts/runtime/protocol.ts';
import { bundleSections } from './bundle-sections.ts';
import { dump } from './dump.ts';
import { ASCENT, CHARACTER_WIDTH, DESCENT } from './engine.ts';
import { type EngineRecord, workerTap } from './worker-tap.ts';

const BASE_URL = 'http://page.test/';

/** The network of a program. What it does not answer is a 404. */
export type Network = (
  url: URL,
  init?: RequestInit,
) => Response | Promise<Response> | undefined;

/** How many programs were started: each has the glue as modules of its own. */
let programs = 0;
const ofEngine = (url: string): boolean => url.includes('/binary/engine/');
registerHooks({
  resolve: (specifier, context, next) =>
    next(
      ofEngine(specifier)
        ? `${specifier}&program=${String(programs)}`
        : specifier,
      context,
    ),
});

/** The engine's module, as a server sends it. */
export const engineModule = async (url: URL): Promise<Response> =>
  new Response(await readFile(url), {
    headers: { 'Content-Type': 'application/wasm' },
  });

/** How long a loaded machine may take, for a wait and for a test; an idle one needs a small part of it. */
const WAIT_MS = 30_000;
rstest.setConfig({ testTimeout: 60_000 });

/** `expect.poll` with that bound in place of a second. */
export const eventually = <T>(read: () => T): Eventually<T> =>
  expect.poll(read, { timeout: WAIT_MS });
type Eventually<T> = ReturnType<typeof expect.poll<T>>;

const { defineProperty } = Object;
const { instantiate } = WebAssembly;
const nodeFetch = globalThis.fetch;

export function encode(xml: string): Uint8Array {
  const encoded = encodeLynxXML(xml);
  if (!encoded.success) throw new Error(encoded.message);
  return encoded.buffer;
}

/** A bundle whose main-thread script is `script`. */
export const scriptCard = (script: string): Uint8Array =>
  encode(
    `<lynx engine-version="4.2"><script thread="main">${script}</script></lynx>`,
  );

/** The page's answer to what a card asks of it; what it throws is the failure. */
export type PageAnswers = (
  call: PageRequestMessage['call'],
  ...args: unknown[]
) => unknown;

/** One card, from the page's side. */
export class PageCard {
  readonly number: number;
  /** What the card has sent, in order. */
  readonly received: EngineToMain[] = [];
  /** The ops of its flushes, as `dump` writes them. */
  readonly ops: string[] = [];
  /** What it reported: the message of each error, those of the engine included. */
  readonly errors: string[] = [];
  answers: PageAnswers = (call) => {
    throw new Error(`the test answers no ${call}`);
  };
  /** Called with each message before the page answers it. */
  onMessage: ((message: EngineToMain) => void) | undefined;
  /** The end of the card's channel that is its background script's, which answers what the card waits for. */
  readonly background: Rpc;
  /** What the background script was told to do, by the names of web-core's endpoints, in order. */
  readonly told: unknown[][] = [];
  readonly #channel = new MessageChannel();
  readonly #send: (message: PageToEngine, transfer?: Transferable[]) => void;

  constructor(
    number: number,
    send: (message: PageToEngine, transfer?: Transferable[]) => void,
  ) {
    this.number = number;
    this.#send = send;
    send({ card: number, message: { type: 'open' } });
    this.background = new Rpc(this.#channel.port2, 'bg-to-main');
    this.hear(
      updateBTSChunkEndpoint,
      BackgroundThreadStartEndpoint,
      disposeEndpoint,
    );
  }

  /** Notes each call of these endpoints in `told`. */
  hear(...endpoints: Parameters<Rpc['registerHandler']>[0][]): void {
    for (const endpoint of endpoints) {
      this.background.registerHandler(endpoint, (...args: unknown[]) => {
        this.told.push([endpoint.name, ...args]);
      });
    }
  }

  post(message: MainToEngine, transfer: Transferable[] = []): void {
    this.#send({ card: this.number, message }, transfer);
  }

  start(bundle: Uint8Array, more: Partial<StartMessage> = {}): void {
    this.post({
      type: 'start',
      url: '/card.web.bundle',
      cardUrl: `${BASE_URL}card.web.bundle`,
      baseUrl: BASE_URL,
      bundle: bundleSections(bundle),
      manifest: {},
      background: this.#channel.port1,
      mainThreadModules: {},
      screen: { pixelRatio: 1, pixelWidth: 800, pixelHeight: 600 },
      initData: {},
      processorName: undefined,
      globalProps: {},
      i18nResources: [],
      viewport: VIEWPORT,
      hostFontFamily: 'sans-serif',
      timelines: { scroll: true, view: true },
      transformVW: false,
      transformVH: false,
      transformREM: false,
      transformSP: false,
      isProfiling: false,
      ssr: false,
      ...more,
    }, [this.#channel.port1]);
  }

  close(): void {
    this.#send({ card: this.number, message: { type: 'close' } });
  }

  /** The value of `expression` in the card's scope. */
  run<T>(expression: string): T {
    return tap.run(this.number, expression) as T;
  }

  /** The record of its engine, once it has flushed. */
  get engine(): EngineRecord {
    return tap.engineOf(this.number)!;
  }

  /** Waits for its first screen. */
  async drawn(): Promise<void> {
    await eventually(() => this.ops.some((op) => op.startsWith('set-root ')))
      .toBe(true);
  }

  /** The width and the height of the element with this `id`, as last sent. */
  sizeOf(id: string): number[] | undefined {
    const node = this.ops.findLast((op) => op.endsWith(` "id" "${id}"`))
      ?.split(' ')[1];
    return this.ops.findLast((op) => op.startsWith(`set-layout ${node!} `))
      ?.match(/ w=(\S+) h=(\S+)/)!.slice(1).map(Number);
  }

  /** Takes a message of the Worker. */
  receive(message: EngineToMain): void {
    this.received.push(message);
    this.onMessage?.(message);
    switch (message.type) {
      case 'flush':
        this.ops.push(...dump(message.buffer));
        return;
      case 'error':
        this.errors.push(message.message);
        return;
      case 'scriptError':
        this.errors.push(String(message.error));
        return;
      case 'elementRect':
        this.post({
          type: 'elementRectResult',
          id: message.id,
          rect: {
            id: message.elementId,
            left: 0,
            right: 0,
            top: 0,
            bottom: 0,
            width: 0,
            height: 0,
          },
        });
        return;
      case 'pageRequest':
        this.#answer(message);
    }
  }

  #answer({ id, call, args }: PageRequestMessage): void {
    try {
      const value = this.answers(call, ...args);
      if (id === undefined) return;
      this.post({ type: 'pageAnswer', id, failed: false, value });
    } catch (value) {
      if (id === undefined) throw value;
      this.post({ type: 'pageAnswer', id, failed: true, value });
    }
  }
}

export const VIEWPORT: Viewport = {
  width: 300,
  height: 200,
  snapRatio: 1,
  autoWidth: false,
  autoHeight: false,
};

class Face {
  readonly loaded: Promise<this> = Promise.resolve(this);
  load = (): Promise<this> => this.loaded;
}

/** What nothing caught and no listener of the program prevented. */
const uncaught: unknown[] = [];

/** Gives the program the event a Worker has for `error`; whether it took it. */
function taken(type: string, facts: object): boolean {
  const event = Object.assign(new Event(type, { cancelable: true }), facts);
  self.dispatchEvent(event);
  return event.defaultPrevented;
}

process.removeAllListeners('unhandledRejection');
process.on('unhandledRejection', (reason) => {
  if (!taken('unhandledrejection', { reason })) uncaught.push(reason);
});
process.removeAllListeners('uncaughtException');
process.on('uncaughtException', (error) => {
  if (!taken('error', { error })) uncaught.push(error);
});

export class EngineWorkerProgram {
  /** The rejections and the errors no card was told of. A test takes those it expects; `end` fails for the rest. */
  readonly uncaught: unknown[] = uncaught;
  readonly #cards = new Map<number, PageCard>();
  readonly #port: MessagePort;

  constructor(port: MessagePort) {
    this.#port = port;
    port.onmessage = ({ data }: MessageEvent<EngineToPage>) => {
      if ('card' in data) this.#cards.get(data.card)?.receive(data.message);
    };
  }

  /** Opens a card, which has nothing before its `start`. */
  open(): PageCard {
    const card = new PageCard(
      this.#cards.size + 1,
      (message, transfer = []) => {
        this.#port.postMessage(message, transfer);
      },
    );
    this.#cards.set(card.number, card);
    return card;
  }

  /** Opens a card, starts it and waits for its first screen. */
  async show(
    bundle: Uint8Array,
    more?: Partial<StartMessage>,
  ): Promise<PageCard> {
    const card = this.open();
    card.start(bundle, more);
    await card.drawn();
    return card;
  }

  /** The glue of an instance, to make an `Engine` over the pointer of a record. */
  async engineOf({ engine }: PageCard): Promise<Engine> {
    const url = new URL(
      '../../binary/engine/web_core_wasm.js',
      import.meta.url,
    );
    url.searchParams.set('instance', String(engine.instance + 1));
    const { Engine } = await import(
      /* webpackIgnore: true */ url.href
    ) as typeof import('../../ts/engine/web_core_wasm.js');
    return Object.assign(Object.create(Engine.prototype) as Engine, {
      __wbg_ptr: engine.pointer,
    });
  }

  /** Closes the cards: each engine is freed once and was not called after that. */
  async end(): Promise<void> {
    for (const card of this.#cards.values()) card.close();
    await allFreed();
    expect(tap.engines.map(({ freed }) => freed))
      .toEqual(tap.engines.map(() => 1));
    expect(tap.late).toBe(0);
    expect(this.uncaught).toEqual([]);
    this.#port.close();
  }
}

/** Waits until no engine is left. */
export const allFreed = (): Promise<void> =>
  eventually(() => tap.engines.every(({ freed }) => freed > 0)).toBe(true);

/** One turn of the event loop, after which what was posted before has arrived. */
export const turn = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve));

/** Evaluates the program. `network` answers its requests, those for the engine's module included. */
export async function startProgram(
  network: Network = () => undefined,
): Promise<EngineWorkerProgram> {
  programs += 1;
  uncaught.length = 0;
  Object.defineProperty = defineProperty;
  WebAssembly.instantiate = instantiate;
  const { port1, port2 } = new MessageChannel();
  const realm = Object.assign(new EventTarget(), {
    postMessage: (message: unknown, transfer: Transferable[]) => {
      port2.postMessage(message, transfer);
    },
    fonts: new Set(),
    // The id of a timer is a number, as a Worker's, and no object of Node.
    setTimeout: (handler: () => void, delay?: number) =>
      Number(setTimeout(handler, delay)),
    clearTimeout,
    setInterval: (handler: () => void, delay?: number) =>
      Number(setInterval(handler, delay)),
    clearInterval,
    requestAnimationFrame: (callback: FrameRequestCallback) =>
      setTimeout(() => {
        callback(performance.now());
      }, 16),
    cancelAnimationFrame: clearTimeout,
  });
  port2.onmessage = ({ data }) => {
    realm.dispatchEvent(new MessageEvent('message', { data }));
  };
  Object.assign(globalThis, {
    self: realm,
    FontFace: Face,
    OffscreenCanvas: class {
      getContext = () => ({
        measureText: (text: string) => ({
          width: text.length * CHARACTER_WIDTH,
          fontBoundingBoxAscent: ASCENT,
          fontBoundingBoxDescent: DESCENT,
        }),
      });
    },
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      // An answer comes in a task of its own, where Node gives that of a
      // `data:` URL in the task of the call.
      await new Promise((resolve) => setImmediate(resolve));
      if (url.protocol === 'data:') return nodeFetch(url, init);
      return await network(url, init)
        ?? (ofEngine(url.href)
          ? engineModule(url)
          : new Response(null, { status: 404 }));
    },
  });
  workerTap();
  rstest.resetModules();
  await import('../../ts/engine-worker/index.ts');
  return new EngineWorkerProgram(port1);
}
