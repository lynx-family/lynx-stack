// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

export interface Document<Node> {
  createElement(type: string): Node;
  createElementNS(namespace: string | null, type: string): Node;
  createTextNode(text: string | number): Node;
}

export function createDocument<Node>(
  createElement: (type: string) => Node,
  createTextNode: (text: string | number) => Node,
): Document<Node> {
  return {
    createElement,
    createElementNS(_namespace, type) {
      return createElement(type);
    },
    createTextNode,
  };
}
