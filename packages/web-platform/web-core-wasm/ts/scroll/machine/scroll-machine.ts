// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The scroll machine as a view of the page uses it: what a flush has for it, and
// what the engine's Worker is still to be told.
//
// What a flush has for the machine is staged as its ops are read and given in one
// `commit`, because a command is to be read with the data of its flush. `commit`
// answers the containers whose offset has to be written: those it moved, which no
// report names, and a new one that does not stand at 0. A container that is
// removed and added in one flush is another element, so it counts as new.
//
// `takeNews` is what the Worker is sent. It answers nothing when nothing was moved
// and no further command was applied. Reports that name no container still have to
// be sent: the document waits for the number.

import { same, type Vector, ZERO } from './area.ts';
import type { ScrollCommand, ScrollContainer, ScrollReports } from './data.ts';
import { Machine } from './machine.ts';

export class ScrollMachine extends Machine {
  #removed: number[] = [];
  #containers: ScrollContainer[] = [];
  #commands: ScrollCommand[] = [];
  /** The number of the last command the Worker was told was applied. */
  #confirmed = 0;

  stageContainer(container: ScrollContainer): void {
    this.#containers.push(container);
  }

  stageRemoved(id: number): void {
    this.#removed.push(id);
  }

  stageCommand(command: ScrollCommand): void {
    this.#commands.push(command);
  }

  /** Gives the machine what is staged. The ids are in the order of the numbers. */
  commit(): number[] {
    const update = {
      removed: this.#removed,
      containers: this.#containers,
      commands: this.#commands,
    };
    this.#removed = [];
    this.#containers = [];
    this.#commands = [];
    const removed = new Set(update.removed);
    const before = new Map<number, Vector>();
    for (const { id } of [...update.containers, ...update.commands]) {
      before.set(id, removed.has(id) ? ZERO : this.offset(id));
    }
    this.update(update);
    return [...before]
      .filter(([id, offset]) => !same(this.offset(id), offset))
      .map(([id]) => id)
      .sort((a, b) => a - b);
  }

  takeNews(): ScrollReports | undefined {
    const taken = this.takeReports();
    if (taken.reports.length === 0 && taken.applied === this.#confirmed) {
      return undefined;
    }
    this.#confirmed = taken.applied;
    return taken;
  }
}
