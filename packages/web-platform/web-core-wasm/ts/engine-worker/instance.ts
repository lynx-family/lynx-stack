// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The engine's WebAssembly module, compiled once per Worker, and its instance,
// one for every card.
//
// Goal: a card costs an `Engine` in a memory the Worker already has, and not an
// instantiation and a memory of its own. No call into the instance starts while
// another runs: the module calls no JavaScript function.
//
// The wasm-bindgen glue keeps its instance in variables of its module, and its
// `init` answers a second call with the first instance. So an instance needs an
// evaluation of the glue of its own: the file is imported by URL with the
// instance's number in the query, for the first instance as for any other. A
// bundler must leave the import and the file as they are
// (`docs/lynx-view-compat.md`, "How the files are served").
//
// A trap (`WebAssembly.RuntimeError`: a Rust panic, a failed allocation) leaves
// the instance's memory in an unknown state. Then it is retired: the cards on
// it go on until they fail themselves, and the next card gets another instance.
// An ordinary error the engine throws does not retire it.
//
// The trap is recognised by what it leaves. A card's script may catch what a
// call throws, so no handler sees every trap, and a wrapper around every call
// would cost each of them. But wasm-bindgen borrows the `Engine` for the length
// of a call, and only a trap ends one without giving the borrow back.
// `checkIntact`, which borrows it again, then throws. It is asked of each live
// engine when a card needs an instance. The calls made here, some of which have
// no `Engine`, are watched for the error's class.
//
// An engine is freed when its card is closed. The memory is the next card's to
// use; it does not go back to the system before the Worker is gone, and neither
// does that of a retired instance, whose glue stays in the Worker's module map.
//
// A font's bytes come from the page (`addFont`) and are copied into the
// instance's memory for the first card that names it; every engine that
// registers the font shares that copy, and the bytes that came are let go of.
// The page has them for the document's `FontFace`, so an instance after this one
// asks for them again.
//
// The page draws with the engine's font for characters without a font, so an
// instance sends it ahead of any flush.

import type { Engine, FontFile } from '../engine/web_core_wasm.js';
import type { EngineToPage, FontMessage } from '../runtime/protocol.ts';

type Glue = typeof import('../engine/web_core_wasm.js');

const scope = self as unknown as DedicatedWorkerGlobalScope;

let compiled: Promise<WebAssembly.Module> | undefined;

/** The compiled module; the first call, or the first after a failure, starts the request and the compile. */
export function engineModule(): Promise<WebAssembly.Module> {
  if (compiled === undefined) {
    const url = new URL('../engine/web_core_wasm_bg.wasm', import.meta.url);
    compiled = WebAssembly.compileStreaming(fetch(url));
    compiled.catch(() => {
      compiled = undefined;
    });
  }
  return compiled;
}

/** The fonts that have come and are in no instance yet. */
const arrived = new Map<string, Uint8Array>();
/** What waits for the fonts the page was asked for again. */
const asked = new Map<string, (() => void)[]>();

/** Takes a font of the page, which every card may name from now on. */
export function addFont({ alias, bytes }: FontMessage['font']): void {
  arrived.set(alias, new Uint8Array(bytes));
  const waiting = asked.get(alias);
  asked.delete(alias);
  for (const resolve of waiting ?? []) resolve();
}

function askForFont(alias: string): Promise<void> {
  return new Promise((resolve) => {
    const waiting = asked.get(alias);
    if (waiting !== undefined) {
      waiting.push(resolve);
      return;
    }
    asked.set(alias, [resolve]);
    scope.postMessage({ fontWanted: alias } satisfies EngineToPage);
  });
}

let imports = 0;
/** The glue of the next instance. */
let evaluated: Promise<Glue> | undefined;

function loadGlue(): Promise<Glue> {
  if (evaluated === undefined) {
    imports += 1;
    const url = new URL('../engine/web_core_wasm.js', import.meta.url);
    url.searchParams.set('instance', String(imports));
    evaluated = import(
      /* webpackIgnore: true */ /* @vite-ignore */ url.href
    ) as Promise<Glue>;
    evaluated.catch(() => {
      evaluated = undefined;
    });
  }
  return evaluated;
}

export class EngineInstance {
  readonly #glue: Glue;
  readonly #engines = new Set<Engine>();
  readonly #fonts = new Map<string, FontFile>();
  #trapped = false;

  constructor(glue: Glue) {
    this.#glue = glue;
  }

  /** Whether a call into the instance has trapped. */
  get retired(): boolean {
    if (!this.#trapped) {
      try {
        for (const engine of this.#engines) engine.checkIntact();
      } catch {
        this.#trapped = true;
      }
    }
    return this.#trapped;
  }

  createEngine(
    width: number,
    height: number,
    snapRatio: number,
    autoHeight: boolean,
  ): Engine {
    const engine = this.#watched(() =>
      new this.#glue.Engine(width, height, snapRatio, autoHeight)
    );
    this.#engines.add(engine);
    return engine;
  }

  /** Has the fonts the page sent under `aliases` in the instance: nothing when they are, else what settles once they are. */
  loadFonts(aliases: readonly string[]): Promise<void> | undefined {
    const missing = aliases.filter((alias) => !this.#takeFont(alias));
    return missing.length === 0
      ? undefined
      : Promise.all(missing.map((alias) => this.#awaitFont(alias))).then(
        () => undefined,
      );
  }

  /** The instance's one copy of a font `loadFonts` has seen to. */
  fontFile(alias: string): FontFile {
    const file = this.#fonts.get(alias);
    if (file === undefined) throw new Error(`the page sent no font ${alias}`);
    return file;
  }

  /** Copies the font in if it has come; whether the instance has it. */
  #takeFont(alias: string): boolean {
    if (this.#fonts.has(alias)) return true;
    const bytes = arrived.get(alias);
    if (bytes === undefined) return false;
    this.#fonts.set(alias, this.copyFont(bytes));
    arrived.delete(alias);
    return true;
  }

  async #awaitFont(alias: string): Promise<void> {
    // Another instance may take the bytes first.
    while (!this.#takeFont(alias)) await askForFont(alias);
  }

  /** A copy of `bytes` of its own, which the caller frees. */
  copyFont(bytes: Uint8Array): FontFile {
    return this.#watched(() => new this.#glue.FontFile(bytes));
  }

  checkFinish(duration: number, iterations: number): string | undefined {
    return this.#watched(() =>
      this.#glue.Engine.checkFinish(duration, iterations)
    );
  }

  /** Frees an engine made here, once; one a call trapped in cannot be freed. */
  free(engine: Engine): void {
    if (!this.#engines.delete(engine)) return;
    try {
      engine.free();
    } catch (error) {
      this.#trapped = true;
      if (error instanceof WebAssembly.RuntimeError) {
        console.error('the engine failed as a card was closed:', error);
      }
    }
  }

  #watched<T>(call: () => T): T {
    try {
      return call();
    } catch (error) {
      if (error instanceof WebAssembly.RuntimeError) this.#trapped = true;
      throw error;
    }
  }
}

async function instantiate(): Promise<EngineInstance> {
  const [glue, module] = await Promise.all([loadGlue(), engineModule()]);
  await glue.default({ module_or_path: module });
  evaluated = undefined;
  const message: EngineToPage = {
    missingFont: {
      alias: glue.FontFile.missingAlias(),
      bytes: glue.FontFile.missingBytes(),
    },
  };
  scope.postMessage(message);
  return new EngineInstance(glue);
}

let current: Promise<EngineInstance> | undefined;

/**
 * The instance a card that starts now runs on. The cards that ask while it is
 * made wait for the same one, and a failure is theirs; the next card tries again.
 */
export async function engineInstance(): Promise<EngineInstance> {
  for (;;) {
    if (current === undefined) {
      const made = instantiate();
      current = made;
      made.catch(() => {
        if (current === made) current = undefined;
      });
    }
    const asked = current;
    const instance = await asked;
    if (!instance.retired) return instance;
    if (current === asked) current = undefined;
  }
}
