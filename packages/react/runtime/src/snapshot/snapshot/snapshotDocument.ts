// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { createDocument } from '../../shared/document.js';
import type { Document } from '../../shared/document.js';

/** Creates the host document that Preact uses for a Snapshot node and its descendants. */
export function createSnapshotDocument<Node extends { setAttribute(key: number, value: string | number): void }>(
  NodeConstructor: new(type: string) => Node,
): Document<Node> {
  return createDocument(
    type => new NodeConstructor(type),
    text => {
      const node = new NodeConstructor(null as unknown as string);
      node.setAttribute(0, text);
      Object.defineProperty(node, 'data', {
        set(value: string | number) {
          node.setAttribute(0, value);
        },
      });
      return node;
    },
  );
}
