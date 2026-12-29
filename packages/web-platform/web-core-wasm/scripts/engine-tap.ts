// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What the checks see of a view's engine, which runs in the page's one engine
// Worker (`ts/engine-worker/`). The shipped program has nothing for it: both
// halves replace functions of the browser before the program runs.
//
// `ENGINE_TAP` is script text for a check's page, run before the client entry
// is imported. It replaces `Worker` and so sees the Worker's channel. It keeps
// one record per card in `window.engines`, in the order the views started: the
// `view`, the number of its `card`, the `worker`, and the messages of both
// directions, `sent` to the engine and `received` from it; the last sent is
// `close`. A check that has to look at a message before it is handled defines
// `engineReceived` or `engineSent`. `window.engineFonts` has the alias of each
// font sent to the Worker. `deliver` hands the page a message as if the
// card had sent it, and `deliverToEngine` sends the card one. `run` answers an
// expression evaluated in the card's scope, once the page has applied what the
// card posted before the value was there. A record's view is
// the one whose size is observed next after the card's `open`, which the view's
// constructor does in the same call.
//
// `tapEngineWorkers` is called in a check's `prepare`. Every Worker then waits
// as it starts, and `WORKER_TAP` is evaluated in the engine's over the DevTools
// protocol before its program runs. It leaves `tap` on the Worker's global:
//
// - `tap.scopes`: each card's scope, by the card's number. The program marks a
//   scope by defining `globalThis` on it, in the call that handles `open`.
// - `tap.instances`: the exports of each WebAssembly instance; `tap.fontFiles`:
//   how many font files were copied into each.
// - `tap.engines`: a record per `Engine`, in the order they were made: the
//   number of its `instance`, its `pointer`, `ticks`, `replacements` (how often
//   its card's style sheet was replaced), `freed` (how often it was
//   freed), its `card`, which is known once it has flushed (the flush a card
//   posts is what the last call of the glue returned), and `exports`, which each
//   call on this engine goes through, so a check can count, replace or break
//   the calls of one view.
// - `tap.logged`: what was written to the Worker's console, by `warn` and
//   `error`, each call as text.
// - `tap.late`: the calls made on an engine that was freed already.
// - `tap.handle(record)`: an `Engine` of the glue over the record's pointer, to
//   read the layout of a node that has no element.
//
// `inEngine` is `run` of the view with an id. `inWorker` evaluates in the Worker,
// and `engineRecord` is the expression of a view's record there.

import type { DevToolsEvent } from './chrome.ts';
import { evaluate, lynxViewTag, session } from './chrome-check.ts';

export const ENGINE_TAP: string = String.raw`
window.engines = []
window.engineFonts = []
{
  let opened
  const { observe } = ResizeObserver.prototype
  ResizeObserver.prototype.observe = function (target, ...rest) {
    if (opened !== undefined && target.localName === '${lynxViewTag}') {
      opened.view = target
      opened = undefined
    }
    return observe.call(this, target, ...rest)
  }
  const tapWorker = (worker) => {
    const cards = new Map(), runs = []
    worker.addEventListener('message', ({ data: { card, message, ran, value, error } }) => {
      if (ran !== undefined) {
        const { resolve, reject } = runs[ran]
        if (error === undefined) resolve(value)
        else reject(new Error(error))
      }
      const record = cards.get(card)
      if (record === undefined) return
      record.received.push(message)
      window.engineReceived?.(record, message)
    })
    const post = worker.postMessage
    worker.postMessage = function (data, ...rest) {
      if ('font' in data) {
        engineFonts.push(data.font.alias)
        return post.call(this, data, ...rest)
      }
      const { card, message } = data
      if (message.type === 'open') {
        opened = {
          view: undefined, card, worker, sent: [], received: [],
          deliver: (message) => worker.dispatchEvent(new MessageEvent('message', { data: { card, message } })),
          deliverToEngine: (message) => worker.postMessage({ card, message }),
          run: (text) => new Promise((resolve, reject) => {
            post.call(worker, { run: runs.push({ resolve, reject }) - 1, card, text })
          }),
        }
        cards.set(card, opened)
        engines.push(opened)
      } else {
        const record = cards.get(card)
        record.sent.push(message)
        window.engineSent?.(record, message)
      }
      return post.call(this, data, ...rest)
    }
  }
  window.Worker = class extends Worker {
    constructor(url, options) {
      super(url, options)
      if (String(url).includes('/dist/engine-worker/')) tapWorker(this)
    }
  }
}
window.engineOf = (id) => engines.findLast(({ view }) => view === document.getElementById(id))
`;

const WORKER_TAP = String.raw`
{
  const scopes = new Map(), instances = [], fontFiles = [], engines = []
  let opened, last
  self.tap = {
    scopes, instances, fontFiles, engines, late: 0,
    logged: { warn: [], error: [] },
    engineOf: (card) => engines.findLast((record) => record.card === card),
    run: (card, text) => new Function('scope', 'text', 'with (scope) { return eval(text) }')(scopes.get(card), text),
    async handle({ instance, pointer }) {
      const { Engine } = await import(new URL('../engine/web_core_wasm.js?instance=' + (instance + 1), location.href))
      return Object.assign(Object.create(Engine.prototype), { __wbg_ptr: pointer })
    },
  }
  for (const level of ['warn', 'error']) {
    const log = console[level]
    console[level] = (...values) => {
      tap.logged[level].push(values.map(String).join(' '))
      log.apply(console, values)
    }
  }
  const { defineProperty } = Object
  const post = self.postMessage
  self.addEventListener('message', async (event) => {
    const { card, message, run: ran, text } = event.data
    if (message?.type === 'open') opened = card
    if (ran === undefined) return
    event.stopImmediatePropagation()
    try {
      post.call(self, { ran, value: await tap.run(card, text) })
    } catch (error) {
      post.call(self, { ran, error: String(error?.stack ?? error) })
    }
  })
  Object.defineProperty = (target, name, descriptor) => {
    if (name === 'globalThis' && descriptor.value === target) scopes.set(opened, target)
    return defineProperty(target, name, descriptor)
  }
  self.postMessage = function (data, ...rest) {
    if (data?.message?.type === 'flush' && last !== undefined) last.card ??= data.card
    return post.call(self, data, ...rest)
  }
  const { instantiate } = WebAssembly
  WebAssembly.instantiate = async (module, imports) => {
    const { exports } = await instantiate.call(WebAssembly, module, imports)
    const instance = instances.push(exports) - 1
    const live = new Map()
    fontFiles[instance] = 0
    const tapped = {
      ...exports,
      fontfile_new(...bytes) {
        fontFiles[instance] += 1
        return exports.fontfile_new(...bytes)
      },
    }
    for (const name of Object.keys(exports)) {
      if (!name.startsWith('engine_') && name !== '__wbg_engine_free') continue
      // The one static function of Engine.
      if (name === 'engine_checkFinish') continue
      tapped[name] = (pointer, ...values) => {
        const record = live.get(pointer)
        if (record === undefined) {
          tap.late += 1
          return exports[name](pointer, ...values)
        }
        last = record
        return record.exports[name](pointer, ...values)
      }
    }
    tapped.engine_new = (...viewport) => {
      const pointer = exports.engine_new(...viewport)
      const record = {
        instance, pointer, ticks: 0, replacements: 0, freed: 0, card: undefined,
        exports: {
          ...exports,
          engine_tick(...values) {
            record.ticks += 1
            return exports.engine_tick(...values)
          },
          engine_replaceEntrySheet(...values) {
            record.replacements += 1
            return exports.engine_replaceEntrySheet(...values)
          },
          __wbg_engine_free(...values) {
            record.freed += 1
            live.delete(pointer)
            return exports.__wbg_engine_free(...values)
          },
        },
      }
      live.set(pointer, record)
      engines.push(record)
      return pointer
    }
    return { module, instance: { exports: tapped } }
  }
}
`;

/** The engine Workers that live, by DevTools session, in the order they started. */
export const engineWorkers: string[] = [];

async function attached({ method, params }: DevToolsEvent): Promise<void> {
  const id = params['sessionId'] as string;
  if (method === 'Target.detachedFromTarget') {
    const at = engineWorkers.indexOf(id);
    if (at !== -1) engineWorkers.splice(at, 1);
  }
  if (method !== 'Target.attachedToTarget') return;
  const { url } = params['targetInfo'] as { url: string };
  if (url.includes('/dist/engine-worker/')) {
    engineWorkers.push(id);
    await evaluate(WORKER_TAP, id);
  }
  await session.send('Runtime.runIfWaitingForDebugger', {}, id);
}

/** Attaches to every Worker the page starts from now on, and taps the engine's. */
export async function tapEngineWorkers(): Promise<void> {
  engineWorkers.length = 0;
  session.listen((event) => {
    // A Worker that ends as it starts has no session to answer.
    attached(event).catch(() => undefined);
  });
  await session.send('Target.setAutoAttach', {
    autoAttach: true,
    waitForDebuggerOnStart: true,
    flatten: true,
  });
}

/** The value of `expression` in the page's engine Worker, the first that lives, or in another. */
export function inWorker<T>(
  expression: string,
  worker: string | undefined = engineWorkers[0],
): Promise<T> {
  return evaluate<T>(expression, worker);
}

const cardOf = (view: string): Promise<number> =>
  evaluate<number>(`engineOf(${JSON.stringify(view)}).card`);

/** The value of `expression` in the scope of the card of the view with this id. */
export function inEngine<T>(expression: string, view = 'view'): Promise<T> {
  return evaluate<T>(
    `engineOf(${JSON.stringify(view)}).run(${JSON.stringify(expression)})`,
  );
}

/** What `inWorker` finds the engine record of the view with this id by. */
export async function engineRecord(view = 'view'): Promise<string> {
  return `tap.engineOf(${String(await cardOf(view))})`;
}
