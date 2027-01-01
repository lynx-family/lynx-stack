// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What a test sees inside the engine's Worker (`ts/engine-worker/`): the scope of
// each card, and each engine with the calls made on it. The shipped program has
// nothing for it: `workerTap` replaces functions of the realm before the program
// that calls them runs.
//
// It is one function that reads nothing of this module, because
// `web-core-e2e/tests/web-core-wasm/support/engine-tap.ts` sends its text to a
// Worker of a browser. In Node `engine-worker.ts` calls it.
//
// The program marks the object that stands for a card's global object by defining
// `globalThis` on it, in the call that handles `open`. The engines are seen in
// the exports of the WebAssembly instances, through which the glue makes every
// call. Whose an engine is, is known once it has flushed: the flush a card posts
// is what the last call of the glue returned.

type Exports = Record<string, (...values: number[]) => unknown>;

export interface EngineRecord {
  /** The number of its instance in `instances`. */
  instance: number;
  pointer: number;
  /** How often it was freed. */
  freed: number;
  /** Its card, once it has flushed. */
  card: number | undefined;
  /** What each call on this engine goes through, for a test to count or replace. */
  exports: Exports;
}

export interface WorkerTap {
  /** The scope of each card, by the card's number. */
  scopes: Map<number, object>;
  /** The value of `expression` in the scope of a card. */
  run: (card: number, expression: string) => unknown;
  /** The exports of each instance of the engine's module. */
  instances: Exports[];
  /** Every engine that was made, in order. */
  engines: EngineRecord[];
  engineOf: (card: number) => EngineRecord | undefined;
  /** The calls made on an engine that was freed. */
  late: number;
}

declare global {
  /** Only in the engine's Worker. */
  // eslint-disable-next-line no-var
  var tap: WorkerTap;
}

export function workerTap(): void {
  const scopes: WorkerTap['scopes'] = new Map();
  const instances: Exports[] = [];
  const engines: EngineRecord[] = [];
  let opened: number;
  let last: EngineRecord | undefined;
  globalThis.tap = {
    scopes,
    run: (card, expression) =>
      // eslint-disable-next-line @typescript-eslint/no-implied-eval
      (new Function(
        'scope',
        'expression',
        'with (scope) { return eval(expression) }',
      ) as (scope: object, expression: string) => unknown)(
        scopes.get(card)!,
        expression,
      ),
    instances,
    engines,
    engineOf: (card) => engines.findLast((record) => record.card === card),
    late: 0,
  };

  self.addEventListener('message', (event) => {
    const { card, message } = (event as MessageEvent<
      { card: number; message?: { type: string } }
    >).data;
    if (message?.type === 'open') opened = card;
  });
  const { defineProperty } = Object;
  Object.defineProperty = (target, name, descriptor) => {
    if (name === 'globalThis' && descriptor.value === target) {
      scopes.set(opened, target as object);
    }
    return defineProperty(target, name, descriptor);
  };
  const { postMessage } = self;
  self.postMessage = (
    data: { card?: number; message?: { type: string } },
    ...rest: unknown[]
  ) => {
    if (data.message?.type === 'flush' && last !== undefined) {
      last.card ??= data.card;
    }
    (postMessage as (...values: unknown[]) => void).call(self, data, ...rest);
  };

  /** The exports with every call on an engine going through its record. */
  const tapped = (exports: Exports, instance: number): Exports => {
    const live = new Map<number, EngineRecord>();
    const through: Exports = { ...exports };
    for (const name of Object.keys(exports)) {
      // `checkFinish` is the one static function of `Engine`.
      if (
        !/^(?:engine_|__wbg_engine_free$)/.test(name)
        || name === 'engine_checkFinish'
      ) continue;
      through[name] = (pointer, ...values) => {
        const record = live.get(pointer!);
        if (record === undefined) {
          tap.late += 1;
          return exports[name]!(pointer!, ...values);
        }
        last = record;
        return record.exports[name]!(pointer!, ...values);
      };
    }
    through['engine_new'] = (...viewport) => {
      const pointer = exports['engine_new']!(...viewport) as number;
      const record: EngineRecord = {
        instance,
        pointer,
        freed: 0,
        card: undefined,
        exports: {
          ...exports,
          __wbg_engine_free: (...values) => {
            record.freed += 1;
            live.delete(pointer);
            return exports['__wbg_engine_free']!(...values);
          },
        },
      };
      live.set(pointer, record);
      engines.push(record);
      return pointer;
    };
    return through;
  };
  const instantiate = WebAssembly.instantiate as (
    module: WebAssembly.Module,
    imports?: WebAssembly.Imports,
  ) => Promise<WebAssembly.Instance>;
  Object.assign(WebAssembly, {
    instantiate: async (
      module: WebAssembly.Module,
      imports?: WebAssembly.Imports,
    ) => {
      const made = await instantiate.call(WebAssembly, module, imports);
      const exports = made.exports as unknown as Exports | undefined;
      // Another module of the realm, such as the HTTP parser that the first
      // `fetch` of Node 22 instantiates: it is given as it was made.
      if (exports?.['engine_new'] === undefined) return made;
      instances.push(exports);
      return {
        module,
        instance: { exports: tapped(exports, instances.length - 1) },
      };
    },
  });
}
