// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The numbers a session names nodes by. The engine's node numbers do not leave
// the entry: they are large, and a later engine can give one again. An id is
// given when a node is first answered, counting from 1, and `clear` forgets the
// nodes but not the count, so an id a client kept from before names nothing.

export class NodeIds {
  #next = 1;
  readonly #ids = new Map<number, number>();
  readonly #nodes = new Map<number, number>();

  idOf(node: number): number {
    let id = this.#ids.get(node);
    if (id === undefined) {
      id = this.#next;
      this.#next += 1;
      this.#ids.set(node, id);
      this.#nodes.set(id, node);
    }
    return id;
  }

  nodeOf(id: number): number | undefined {
    return this.#nodes.get(id);
  }

  clear(): void {
    this.#ids.clear();
    this.#nodes.clear();
  }
}
