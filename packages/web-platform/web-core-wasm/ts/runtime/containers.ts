// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The containers a card loads after its own: lazy components
// (`lynx.QueryComponent`) and external bundles (`lynx.fetchBundle`), from
// either script thread.
//
// A container is fetched and installed once per view, whoever asks: its
// sections go to the engine, which answers the main-thread script's loads from
// them, and the URLs of its background scripts to the Worker. The Worker finds
// them by the name the script used, which may be relative, while the engine
// knows a container by its absolute URL; so each name is told to the Worker
// once more. A failure is not kept: the next call loads again.
//
// The container's page configuration is not applied. Its own style sheet, its
// `StyleInfo`, applies to the whole page when the container is installed, so
// once, and after the sheets that are there. A script that adopts a section of
// the same rules by name adds nothing (`src/realm/sources.rs`).

import type { ExternalBundleResponse } from '@lynx-js/web-core/endpoints';

import type { BackgroundThread } from './background-thread.ts';
import type { RealmCalls } from './protocol.ts';
import type { LoadedBundle } from './resource-loader.ts';

export interface ContainerHost {
  load(url: string): Promise<LoadedBundle>;
  realm(): RealmCalls | undefined;
  readonly background: BackgroundThread;
}

export class Containers {
  readonly #host: ContainerHost;
  /** The background scripts of each container that is installed or on its way, by its absolute URL. */
  readonly #manifests = new Map<string, Promise<Record<string, string>>>();
  /** The names the Worker was told. */
  readonly #named = new Map<string, Promise<void>>();
  /** The components that have been evaluated, by name. */
  readonly #components = new Map<string, Promise<void>>();

  constructor(host: ContainerHost) {
    this.#host = host;
  }

  /** Takes the card's own container, which its start installs and tells the Worker. */
  adopt(url: string, manifest: Record<string, string>): void {
    this.#manifests.set(url, Promise.resolve(manifest));
  }

  /** Has the container a script names by `name` in both threads. */
  register(name: string): Promise<void> {
    return once(this.#named, name, async () => {
      const url = new URL(name, document.baseURI).href;
      const manifest = await once(
        this.#manifests,
        url,
        () => this.#install(url),
      );
      void this.#host.background.addChunks(name, manifest);
    });
  }

  /** `register`, answered as `lynx.fetchBundle` reads it. */
  async fetchBundle(url: string): Promise<ExternalBundleResponse> {
    try {
      await this.register(url);
      return { url, code: 0, errorMsg: '' };
    } catch (error) {
      return { url, code: -1, errorMsg: messageOf(error) };
    }
  }

  /** `register`, then runs the component's main-thread script, once. */
  queryComponent(name: string): Promise<void> {
    return once(this.#components, name, async () => {
      await this.register(name);
      const url = new URL(name, document.baseURI).href;
      this.#host.realm()?.evaluateComponent(url, name);
    });
  }

  async #install(url: string): Promise<Record<string, string>> {
    const { sections, manifest } = await this.#host.load(url);
    this.#host.background.own(manifest);
    this.#host.realm()?.installContainer(url, sections);
    return manifest;
  }
}

export function messageOf(error: unknown): string {
  // An error of the realm's frame is no `Error` of this one.
  const { message } = (error ?? {}) as { message?: unknown };
  return typeof message === 'string' ? message : String(error);
}

/** The value of `key`, made by `make` when there is none; one that fails is not kept. */
function once<T>(
  kept: Map<string, Promise<T>>,
  key: string,
  make: () => Promise<T>,
): Promise<T> {
  const known = kept.get(key);
  if (known !== undefined) return known;
  const made = make();
  kept.set(key, made);
  made.catch(() => {
    kept.delete(key);
  });
  return made;
}
