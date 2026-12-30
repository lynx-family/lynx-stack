// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The sections of a `.web.bundle` as the engine takes them, for the tests:
// what the decode worker gives a page (`ts/runtime/resource-loader.ts`), where
// there is no Worker, except the background scripts, which the engine does not
// read. A bundle here is one `@lynx-js/web-core/encode` has just
// written, so nothing about its container is checked.

import type { BundleSections } from '../../ts/runtime/protocol.ts';

const NAMES: Record<number, Exclude<keyof BundleSections, 'config'>> = {
  2: 'styleInfo',
  3: 'lepusCode',
  4: 'customSections',
  7: 'customSectionsStyleInfo',
};
const CONFIGURATIONS = 6;
/** Two words of magic and the version. */
const HEADER_BYTES = 12;

export function bundleSections(bundle: Uint8Array): BundleSections {
  const view = new DataView(
    bundle.buffer,
    bundle.byteOffset,
    bundle.byteLength,
  );
  const sections: BundleSections = {};
  let at = HEADER_BYTES;
  while (at < bundle.length) {
    const label = view.getUint32(at, true);
    const start = at + 8;
    at = start + view.getUint32(at + 4, true);
    const content = bundle.slice(start, at);
    const name = NAMES[label];
    if (label === CONFIGURATIONS) {
      sections.config = new TextDecoder('utf-16le').decode(content);
    } else if (name !== undefined) sections[name] = content;
  }
  return sections;
}
