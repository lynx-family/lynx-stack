// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The members of `web-core-wasm-internal:host` (`ts/builtins/native.d.ts`) that
// need no engine: timers, the frame demand, URL resolution and the synchronous
// load of a function body. `ts/engine-realm/host/host.ts` makes its exports of
// them.
//
// The browser's own timer, frame and console functions are read off the global
// when this module is evaluated, which is before any built-in:
// `web-core-wasm:timers` replaces the global `setTimeout` family with its own,
// written over this host's `setTimer`, so a host that read the globals later
// would call itself.
//
// `queueTask` queues a task through a `MessageChannel` port posted to
// itself, created here before any built-in runs. A commit after an entry and
// a future's settle each wait for one task, not for a timer: HTML clamps a
// timer to 4 ms once its nesting level passes 5, which every entry inside a
// card's `setInterval` reaches, and a task posted on a port has no clamp.
//
// A synchronous load is answered from the function bodies the realm's side
// already holds (no thread waits on another), and
// a body is compiled over the parameter list the realm names (`compile`), named
// by its URL through `sourceURL` so a stack frame shows it. An engine name
// answers the built-in's namespace.

const scope = globalThis as unknown as
  & WindowOrWorkerGlobalScope
  & AnimationFrameProvider;

export interface Natives {
  setTimeout: (handler: () => void, delay: number) => number;
  setInterval: (handler: () => void, delay: number) => number;
  clearTimeout: (id: number) => void;
  requestAnimationFrame: (callback: (time: number) => void) => number;
  cancelAnimationFrame: (id: number) => void;
  console: Console;
}

const setTimeoutNative = scope.setTimeout.bind(scope);
const setIntervalNative = scope.setInterval.bind(scope);

export const natives: Natives = {
  setTimeout: (handler, delay) => setTimeoutNative(handler, delay),
  setInterval: (handler, delay) => setIntervalNative(handler, delay),
  clearTimeout: scope.clearTimeout.bind(scope),
  requestAnimationFrame: scope.requestAnimationFrame.bind(scope),
  cancelAnimationFrame: scope.cancelAnimationFrame.bind(scope),
  console,
};

const taskChannel = new MessageChannel();
const tasks: (() => void)[] = [];
taskChannel.port1.addEventListener('message', () => {
  tasks.shift()?.();
});
taskChannel.port1.start();

/** Runs `task` in a later task of this realm, with no timer clamp. */
export function queueTask(task: () => void): void {
  tasks.push(task);
  taskChannel.port2.postMessage(undefined);
}

/** A built-in module's namespace, by its engine name. */
export type Namespaces = ReadonlyMap<string, Record<string, unknown>>;

export interface Timers {
  setTimer(delay: number, repeats: boolean): number;
  clearTimer(id: number): void;
}

/**
 * The timer pair over the browser's timers, calling `fire` with the id when
 * one fires. The browser applies HTML's `long` conversion and nesting clamp.
 */
export function createTimers(fire: (id: number) => void): Timers {
  return {
    setTimer(delay: number, repeats: boolean): number {
      let id = 0;
      const run = (): void => {
        fire(id);
      };
      id = repeats
        ? natives.setInterval(run, delay)
        : natives.setTimeout(run, delay);
      return id;
    },
    clearTimer(id: number): void {
      natives.clearTimeout(id);
    },
  };
}

/**
 * `requestScriptFrame` over the browser's animation frames: one frame asked
 * for while the realm has a callback waiting, `begin` called with the
 * frame's time.
 */
export function createFrameDemand(
  begin: (milliseconds: number) => void,
): (pending: boolean) => void {
  let frame: number | undefined;
  return (pending: boolean): void => {
    if (pending && frame === undefined) {
      frame = natives.requestAnimationFrame((time) => {
        frame = undefined;
        begin(time);
      });
    } else if (!pending && frame !== undefined) {
      natives.cancelAnimationFrame(frame);
      frame = undefined;
    }
  };
}

/** `resolveUrl`: `url` resolved against the page's base URL, as web-core resolves what a card fetches. */
export function resolveUrl(url: string, base: string): string {
  if (!URL.canParse(url, base)) {
    throw new TypeError(
      `web-core-wasm-internal:host.resolveUrl: \`${url}\` does not resolve against \`${base}\``,
    );
  }
  return new URL(url, base).href;
}

function isJson(url: string): boolean {
  return new URL(url).pathname.endsWith('.json');
}

/** Makes the function of `parameters`, a list as text, whose body is `body`. */
export type CompileBody = (parameters: string, body: string) => unknown;

/** What one realm's module loads are answered from. */
export interface ModuleSources {
  compile: CompileBody;
  namespaces: Namespaces;
  /** The page's base URL, which a relative URL resolves against. */
  base(): string;
  /** The function body an installed container has at an absolute URL. */
  body(url: string): string | undefined;
}

/**
 * `loadModuleSync` over what the realm's side holds: a built-in by its engine
 * name, else the function body at `url`,
 * compiled with `parameters`, or parsed when the URL that answered names a
 * JSON file.
 */
export function loadModuleSync(
  url: string,
  parameters: string,
  sources: ModuleSources,
): LoadedModuleSource {
  const namespace = sources.namespaces.get(url);
  if (namespace !== undefined) return { url, kind: 'module', value: namespace };
  const resolved = resolveUrl(url, sources.base());
  const text = sources.body(resolved);
  if (text === undefined) {
    throw new Error(
      `web-core-wasm-internal:host.loadModuleSync: \`${resolved}\` is no section of a container this view has, and this runtime loads nothing synchronously from the network`,
    );
  }
  if (isJson(resolved)) {
    return { url: resolved, kind: 'json', value: JSON.parse(text) as unknown };
  }
  const value = sources.compile(
    parameters,
    `${text}\n//# sourceURL=${resolved}`,
  );
  return { url: resolved, kind: 'commonjs', value };
}

/** A thrown value as a message and a stack. */
export function describe(
  error: unknown,
): { message: string; stack: string | undefined } {
  if (error instanceof Error) {
    return { message: `${error.name}: ${error.message}`, stack: error.stack };
  }
  return { message: String(error), stack: undefined };
}

/**
 * The namespace of a bundle (`web-core-wasm:main-thread`): every export of its
 * modules, read through on each access, as a live import reads it.
 */
export function bundleNamespace(
  names: readonly string[],
  namespaces: Namespaces,
): Record<string, unknown> {
  const merged: Record<string, unknown> = Object.create(null) as Record<
    string,
    unknown
  >;
  for (const name of names) {
    const namespace = namespaces.get(name);
    if (namespace === undefined) continue;
    for (const key of Object.keys(namespace)) {
      if (Object.hasOwn(merged, key)) continue;
      Object.defineProperty(merged, key, {
        enumerable: true,
        get: () => namespace[key],
      });
    }
  }
  return merged;
}

/** The built-ins of one card program, by engine name, bundle names included. */
export function namespacesOf(
  modules: Readonly<Record<string, Record<string, unknown>>>,
  bundles: Readonly<Record<string, readonly string[]>>,
  hostModules: Readonly<Record<string, Record<string, unknown>>>,
): Map<string, Record<string, unknown>> {
  const namespaces = new Map<string, Record<string, unknown>>(
    Object.entries(modules),
  );
  for (const [name, members] of Object.entries(bundles)) {
    namespaces.set(name, bundleNamespace(members, namespaces));
  }
  for (const [name, members] of Object.entries(hostModules)) {
    namespaces.set(name, members);
  }
  return namespaces;
}

/** What a future settles to: a value, or a failure's text. */
export type Outcome =
  | { value: unknown }
  | { error: string };

export interface Futures {
  /** A future settled with `outcome` from the start. */
  settled(outcome: Outcome): number;
  /** A future that is pending until `settle` is called with its id. */
  pending(): number;
  settle(id: number, outcome: Outcome): void;
  waitFuture(id: number, timeoutMs: number): boolean;
  takeFuture(id: number): unknown;
  settleFuture(id: number): void;
}

/**
 * The realm's `web-core-wasm:future` table, over the contract of `ts/builtins/future.ts`: a future is waited on or converted, an id is taken once,
 * and a delivery is a later task of its own (`queueTask`) that calls
 * `settle` (`__WebCoreWasmSettleFuture`).
 *
 * The one difference: `waitFuture` answers at once, `true` for a settled
 * future and `false`, the contract's timeout, for a pending one. Its answer
 * would arrive as a message, which the realm hears only after the job that
 * waits has ended, so no wait could see it. The future stays pending, as
 * after any timeout, and a later `wait` or `then` answers from it.
 */
export function createFutures(
  settle: (id: number, rejected: boolean, value: unknown) => void,
): Futures {
  /** Each live future: its outcome, `'pending'`, or `'converted'` when a Promise waits for it. */
  const table = new Map<number, Outcome | 'pending' | 'converted'>();
  const waited = new Map<number, Outcome>();
  let next = 1;
  const register = (state: Outcome | 'pending'): number => {
    const id = next;
    next += 1;
    table.set(id, state);
    return id;
  };
  const live = (member: string, id: number): Outcome | 'pending' => {
    const state = table.get(id);
    if (state === undefined || state === 'converted') {
      throw new Error(
        `web-core-wasm-internal:host.${member}: future ${
          String(id)
        } is not pending`,
      );
    }
    return state;
  };
  const deliver = (id: number, outcome: Outcome): void => {
    table.delete(id);
    queueTask(() => {
      if ('error' in outcome) {
        settle(id, true, outcome.error);
      } else {
        settle(id, false, outcome.value);
      }
    });
  };
  return {
    settled: register,
    pending: () => register('pending'),
    settle(id: number, outcome: Outcome): void {
      if (table.get(id) === 'converted') deliver(id, outcome);
      else table.set(id, outcome);
    },
    waitFuture(id: number, _timeoutMs: number): boolean {
      const state = live('waitFuture', id);
      if (state === 'pending') return false;
      table.delete(id);
      waited.set(id, state);
      return true;
    },
    takeFuture(id: number): unknown {
      const outcome = waited.get(id);
      if (outcome === undefined) {
        throw new Error(
          `web-core-wasm-internal:host.takeFuture: future ${
            String(id)
          } has not settled`,
        );
      }
      waited.delete(id);
      if ('error' in outcome) throw new Error(outcome.error);
      return outcome.value;
    },
    settleFuture(id: number): void {
      const state = live('settleFuture', id);
      if (state === 'pending') table.set(id, 'converted');
      else deliver(id, state);
    },
  };
}
