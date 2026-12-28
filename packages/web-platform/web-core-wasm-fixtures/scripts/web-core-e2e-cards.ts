// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
// What the two builds share: the version the cards are compiled for, and the
// place of web-core's end-to-end cards, which are compiled here from their own
// sources. ReactLynx picks its form of a lazy bundle by the engine version:
// from 3.9 on a card calls `lynx.fetchBundle`, and below it
// `__QueryComponent`. `web-core-e2e` builds its cards without a version, so
// its own `dist/` is not used.
import path from 'node:path';

export const engineVersion = '4.1.0';

const cards = path.resolve(
  import.meta.dirname,
  '../../web-core-e2e/tests/reactlynx',
);

/** The entries of `names`, each the card of that name. */
export const webCoreE2eEntries = (
  names: string[],
): Record<string, string> =>
  Object.fromEntries(
    names.map((name) => [name, path.join(cards, name, 'index.jsx')]),
  );
