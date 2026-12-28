// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The engine's WebAssembly instance, one for every view of the page.
//
// Goal: a view costs an `Engine` in a memory the page already has, and not an
// instantiation and a memory of its own. The instance is the page realm's; the
// card's script stays in its view's frame (`engine-realm.ts`), which is given
// the `Engine` and calls it from there. No call into the instance starts while
// another runs: the module calls no function of the page or a card.
//
// The wasm-bindgen glue keeps its instance in variables of its module, and its
// `init` answers a second call with the first instance. So an instance needs an
// evaluation of the glue of its own: the file is imported by URL with the
// instance's number in the query, for the first instance as for any other. The
// first import starts as the client entry evaluates, beside the module's
// compile (`engine-module.ts`), which is not a part of this file because the
// warm-up's Worker takes the module without an instance. A bundler must leave
// the import and the file as they are (`docs/lynx-view-compat.md`, "How the
// files are served").
//
// A trap (`WebAssembly.RuntimeError`: a Rust panic, a failed allocation) leaves
// the instance's memory in an unknown state. Then it is retired: the views on
// it go on until they fail themselves, and the next view gets another instance.
// An ordinary error the engine throws does not retire it.
//
// The trap is recognised by what it leaves. A card's script calls the engine
// from its frame and may catch what a call throws, so no handler sees every
// trap, and a wrapper around every call would cost each of them. But
// wasm-bindgen borrows the `Engine` for the length of a call, and only a trap
// ends one without giving the borrow back. `checkIntact`, which borrows it
// again, then throws. It is asked of each live engine when a view needs an
// instance. The calls made here, some of which have no `Engine`, are watched
// for the error's class, which is this realm's, where the instance was made.
//
// An engine is freed when its view ends. The memory is the next view's to use;
// it does not go back to the system before the page is gone, and neither does
// that of a retired instance, whose glue stays in the page's module map.

import type { Engine, FontFile } from '../engine/web_core_wasm.js';
import { engineModule } from './engine-module.ts';
import { registerMissingFont } from './fonts.ts';

type Glue = typeof import('../engine/web_core_wasm.js');

let imports = 0;
/** The glue of the next instance. */
let evaluated: Promise<Glue> | undefined;

/** Asks for the glue the next instance is made with; the client entry calls it once ahead of any view. */
export function loadEngineGlue(): Promise<Glue> {
  if (evaluated === undefined) {
    imports += 1;
    const url = new URL('../engine/web_core_wasm.js', import.meta.url);
    url.searchParams.set('instance', String(imports));
    evaluated = import(
      /* webpackIgnore: true */ /* @vite-ignore */ url.href
    ) as Promise<Glue>;
    // Also marks the failure as handled on a page that has no view.
    evaluated.catch(() => {
      evaluated = undefined;
    });
  }
  return evaluated;
}

export class EngineInstance {
  readonly #glue: Glue;
  readonly #engines = new Set<Engine>();
  readonly #fonts = new WeakMap<ArrayBuffer, FontFile>();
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

  /**
   * The instance's one copy of a font's bytes, which every engine that registers
   * the file shares. It lasts as long as the page holds `bytes`.
   */
  fontFile(bytes: ArrayBuffer): FontFile {
    let file = this.#fonts.get(bytes);
    if (file === undefined) {
      file = this.#watched(() =>
        new this.#glue.FontFile(new Uint8Array(bytes))
      );
      this.#fonts.set(bytes, file);
    }
    return file;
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
        console.error('the engine failed as a view was removed:', error);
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
  const [glue, module] = await Promise.all([loadEngineGlue(), engineModule()]);
  await glue.default({ module_or_path: module });
  evaluated = undefined;
  registerMissingFont(
    glue.FontFile.missingAlias(),
    glue.FontFile.missingBytes(),
  );
  return new EngineInstance(glue);
}

let current: Promise<EngineInstance> | undefined;

/**
 * The instance a view that starts now runs on. The views that ask while it is
 * made wait for the same one, and a failure is theirs; the next view tries again.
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
