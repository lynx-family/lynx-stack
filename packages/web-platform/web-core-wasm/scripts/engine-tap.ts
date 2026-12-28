// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What the checks see of a view's engine: its program, which runs in a hidden
// frame of the view (`ts/runtime/engine-realm.ts`), and its `Engine`, one of
// the page's WebAssembly instance (`ts/runtime/engine-instance.ts`).
//
// `ENGINE_TAP` is script text for a check's page, run before the client entry
// is imported. It keeps one record per engine in `window.engines`, in the
// order the views started: the view, its frame, and the messages of both
// directions as they are delivered; the page's call of the card's disposal is
// written there as `dispose`, and its return as `disposed`. The program leaves one function on the
// frame's global, which the runtime reads in the frame's `load` event; the tap
// replaces it in a capture listener of that event. A check that
// has to look at a message before it is handled defines `engineReceived` or
// `engineSent`.
//
// `window.instances` has the exports of each WebAssembly instance the page
// made, and `window.fontFiles` how many font files were copied into each. The
// glue is given exports that pass each call on an `Engine` (their first
// argument is its pointer) to its record's `exports`, so a check can count,
// replace or break the calls of one view. A record has the number of its
// `instance`, `pointer`, and `freed`, how often its engine was freed, and the
// `engine` itself, for the layout of a node that has no element, and `calls`,
// what the page calls of the card's realm (`RealmCalls`).
//
// `inEngine` evaluates an expression in the engine's realm.

import { evaluate } from './chrome-check.ts';

export const ENGINE_TAP = String.raw`
window.engines = []
window.instances = []
window.fontFiles = []
let creating
function recordCalls(record, exports, instance, pointer) {
  record.instance = instance
  record.pointer = pointer
  record.exports = {
    ...exports,
    engine_tick(...values) {
      record.ticks += 1
      return exports.engine_tick(...values)
    },
    __wbg_engine_free(...values) {
      record.freed += 1
      return exports.__wbg_engine_free(...values)
    },
  }
}
const { instantiate } = WebAssembly
WebAssembly.instantiate = async (...given) => {
  const { exports } = await instantiate.apply(WebAssembly, given)
  const index = instances.push(exports) - 1
  const records = new Map()
  const tapped = {
    ...exports,
    fontfile_new(...bytes) {
      fontFiles[index] += 1
      return exports.fontfile_new(...bytes)
    },
  }
  fontFiles[index] = 0
  for (const [name, call] of Object.entries(exports)) {
    if (!name.startsWith('engine_') && name !== '__wbg_engine_free') continue
    tapped[name] = (pointer, ...values) => (records.get(pointer)?.exports[name] ?? call)(pointer, ...values)
  }
  tapped.engine_new = (...viewport) => {
    const pointer = exports.engine_new(...viewport)
    records.delete(pointer)
    if (creating !== undefined) {
      recordCalls(creating, exports, index, pointer)
      records.set(pointer, creating)
    }
    return pointer
  }
  const free = tapped.__wbg_engine_free
  tapped.__wbg_engine_free = (pointer, ...values) => {
    free(pointer, ...values)
    records.delete(pointer)
  }
  return { module: given[0], instance: { exports: tapped } }
}
const appendChild = Node.prototype.appendChild
Node.prototype.appendChild = function (child) {
  if (child instanceof HTMLIFrameElement && child.srcdoc.includes('/dist/engine-realm/')) {
    const record = { view: this.host, frame: child, engine: undefined, sent: [], received: [], ticks: 0, exports: undefined, instance: undefined, pointer: undefined, freed: 0, deliver: undefined, deliverToEngine: undefined, calls: undefined }
    engines.push(record)
    child.addEventListener('load', () => tapEngine(record, child.contentWindow), { capture: true, once: true })
  }
  return appendChild.call(this, child)
}
function tapEngine(record, realm) {
  const { connectEngine } = realm
  realm.connectEngine = (page) => {
    record.deliver = page.post
    const { receive, calls } = connectEngine({
      ...page,
      post(message) {
        record.received.push(message)
        window.engineReceived?.(record, message)
        page.post(message)
      },
      createEngine(...viewport) {
        creating = record
        try {
          return record.engine = page.createEngine(...viewport)
        } finally {
          creating = undefined
        }
      },
    })
    record.calls = calls
    record.deliverToEngine = (message) => {
      record.sent.push(message)
      window.engineSent?.(record, message)
      receive(message)
    }
    return {
      receive: record.deliverToEngine,
      calls: {
        ...calls,
        dispose() {
          const message = { type: 'dispose' }
          record.sent.push(message)
          window.engineSent?.(record, message)
          calls.dispose()
          record.received.push({ type: 'disposed' })
        },
      },
    }
  }
}
window.engineOf = (id) => engines.findLast(({ view }) => view === document.getElementById(id))
`;

/** The value of `expression` in the realm of the engine of the view with this id. */
export function inEngine<T>(expression: string, view = 'view'): Promise<T> {
  return evaluate<T>(
    `engineOf(${JSON.stringify(view)}).frame.contentWindow.eval(${
      JSON.stringify(expression)
    })`,
  );
}
