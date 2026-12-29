// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The modules the page gives a card's main-thread script (the element's
// `mainThreadModules`), as `lynx.module(name)` reads them.
//
// The script runs in this Worker, and a call of it cannot wait for the page. So
// the page gives a URL for each name, and the module is imported here, where a
// read is answered at once. The Worker evaluates a module once per URL, so the
// cards of a page that name one URL share it.
//
// Every module the card started with is imported before its script runs. A map
// given later takes effect name by name: one that is gone is gone at once, and a
// new or changed URL when its import has finished, until when the name answers
// what it did. An import that fails leaves its name without a module. What an
// import that was overtaken by a later map ends with is dropped.

import type { ModuleFailedMessage, ModuleUrls } from '../runtime/protocol.ts';

export class MainThreadModules {
  readonly #failed: (message: ModuleFailedMessage) => void;
  readonly #loaded = new Map<string, unknown>();
  /** The URL each name is to have. */
  #wanted = new Map<string, string>();

  constructor(failed: (message: ModuleFailedMessage) => void) {
    this.#failed = failed;
  }

  get(name: string): unknown {
    return this.#loaded.get(name);
  }

  /** Takes the map of the element; settles when each import it needs has ended. */
  async set(modules: ModuleUrls): Promise<void> {
    const before = this.#wanted;
    this.#wanted = new Map(Object.entries(modules));
    for (const name of before.keys()) {
      if (!this.#wanted.has(name)) this.#loaded.delete(name);
    }
    await Promise.all(
      [...this.#wanted].map(async ([name, url]) => {
        if (before.get(name) !== url) await this.#load(name, url);
      }),
    );
  }

  async #load(name: string, url: string): Promise<void> {
    const current = (): boolean => this.#wanted.get(name) === url;
    try {
      const module = await import(
        /* webpackIgnore: true */ /* @vite-ignore */ url
      ) as Record<string, unknown>;
      if (current()) {
        this.#loaded.set(
          name,
          'default' in module ? module['default'] : module,
        );
      }
    } catch (error) {
      if (!current()) return;
      this.#loaded.delete(name);
      this.#failed({ type: 'moduleFailed', name, url, error });
    }
  }
}
