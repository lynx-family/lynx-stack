// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

export interface SnapshotTextDocument<Node extends { setAttribute(key: number, value: string | number): void }> {
  createElement(type: string): Node;
}

export function createSnapshotTextNode<Node extends { setAttribute(key: number, value: string | number): void }>(
  document: SnapshotTextDocument<Node>,
  text: string | number,
): Node {
  const node = document.createElement(null as unknown as string);
  node.setAttribute(0, text);
  Object.defineProperty(node, 'data', {
    set(value: string | number) {
      node.setAttribute(0, value);
    },
  });
  return node;
}

export class SnapshotDocument<Node extends { setAttribute(key: number, value: string | number): void }> {
  constructor(private readonly NodeConstructor: new(type: string) => Node) {}

  createElement(type: string): Node {
    return new this.NodeConstructor(type);
  }

  createElementNS(_namespace: string | null, type: string): Node {
    return this.createElement(type);
  }

  createTextNode(text: string | number): Node {
    return createSnapshotTextNode(this, text);
  }
}
