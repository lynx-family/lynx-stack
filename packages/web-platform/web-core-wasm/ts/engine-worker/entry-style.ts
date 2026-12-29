// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The CSS hot update of a shown card: what `replaceStyleSheetByIdWithBase64`
// of the main-thread `lynx.getDevtool()` does.
//
// `@lynx-js/css-extract-webpack-plugin` encodes all the CSS of a template into
// a bundle of its own and calls the function once per changed CSS id, each time
// with that bundle, so the whole sheet of the entry is replaced and a repeated
// bundle is applied once. The page has the document's decode worker take the
// bundle apart like one that was fetched (`PageRequests.decodeBundle`); the
// engine reads its `StyleInfo`, puts the sheet at the place of the card's own
// and flushes. That happens after the call has
// returned, so a failure is reported on the console and not thrown.
//
// The updates of a view apply in the order of their calls: the loads of one URL
// run one after another (`ts/runtime/resource-loader.ts`), and all are of the
// card's.
//
// As in web-core, an update of the other kind than the card's (`isLazy`) or
// without `StyleInfo` is left out: the hot update runtime does not know on web
// which entry a chunk is of, and sends the update of a lazy bundle for the card.
// The engine keeps no handle of a lazy bundle's sheet (`containers.ts`), so an
// update that names one is refused.

import type { CardProgram } from '../engine-realm/card-host.ts';
import type { BundleSections, StartMessage } from '../runtime/protocol.ts';

function isLazy({ config }: BundleSections): boolean {
  return (JSON.parse(config ?? '{}') as { isLazy?: string }).isLazy === 'true';
}

export interface EntryStyleHost {
  decode(bytes: Uint8Array): Promise<BundleSections>;
  readonly request: CardProgram['request'];
}

export class EntryStyle {
  readonly #cardUrl: string;
  readonly #baseUrl: string;
  readonly #host: EntryStyleHost;
  readonly #lazy: boolean;
  /** The bundle of the last update that applied. */
  #applied: string | undefined;
  /** The bundle of the last update asked for, until it turns out not to apply. */
  #requested: string | undefined;
  /** The lazy bundles whose update was refused. */
  readonly #refused = new Set<string>();

  constructor(
    { cardUrl, baseUrl, bundle }: StartMessage,
    host: EntryStyleHost,
  ) {
    this.#cardUrl = cardUrl;
    this.#baseUrl = baseUrl;
    this.#host = host;
    this.#lazy = isLazy(bundle);
  }

  /** Replaces the card's style sheet with that of a bundle in base64. */
  replace(bundle: string, entry: string | undefined): void {
    if (entry && !this.#isCard(entry)) {
      if (this.#refused.has(entry)) return;
      this.#refused.add(entry);
      console.warn(
        `web-core-wasm does not support the CSS hot update of a lazy bundle: ${entry}`,
      );
      return;
    }
    if (bundle === this.#requested) return;
    this.#requested = bundle;
    void this.#apply(bundle)
      .catch((error: unknown) => {
        console.error('the CSS hot update failed:', error);
      })
      .then(() => {
        if (this.#requested === bundle) this.#requested = this.#applied;
      });
  }

  #isCard(entry: string): boolean {
    return entry === '__Card__'
      || (URL.canParse(entry, this.#baseUrl)
        && new URL(entry, this.#baseUrl).href === this.#cardUrl);
  }

  async #apply(bundle: string): Promise<void> {
    const bytes = Uint8Array.from(atob(bundle), (char) => char.charCodeAt(0));
    const sections = await this.#host.decode(bytes);
    const { styleInfo } = sections;
    if (styleInfo === undefined || isLazy(sections) !== this.#lazy) return;
    await this.#host.request('replaceEntrySheet', styleInfo);
    this.#applied = bundle;
  }
}
