// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The scroll machine: what presses, flings, glides, auto-scrolls and wheel
// sequences do to a table of scroll containers.
//
// It runs on the page's thread, where the input arrives and the offsets are
// shown, while the document it scrolls runs in a Worker. So it knows nothing of a
// document: a container is an id, with the numbers of `ScrollData`. Nothing in
// this directory reads the page, a clock or a global, so its tests run without a
// browser.
//
// What goes in (`ScrollUpdate`): the data of each container that is new or
// changed, the containers that are gone, and the commands of the document in the
// order it numbered them. The machine owns the offsets. An offset that comes with
// a container is read only when the container is new here, and is the one it has
// before the commands of the same update.
//
// The commands of an update were given over several layouts, whose data comes
// once and is the last. So the data is stored first, the commands move the
// offsets without clamping them, and at the end every offset and glide target is
// taken into the range once.
//
// What comes out (`ScrollReports`), after any call: the exact offset, how far it
// moved and the state of each container that moved, came to rest or changed its
// state, and the number of the last command that was applied. A correction by the
// document (`shift`) and a jump it made (`place`) are no movement to report,
// since the document has both.
//
// Times are seconds on one clock that never goes back, positions and offsets CSS
// px.

import { type Axis, same, type Vector, ZERO } from './area.ts';
import type {
  PointerAnswer,
  ScrollReport,
  ScrollReports,
  ScrollState,
  ScrollUpdate,
  WheelAnswer,
  WheelUnit,
} from './data.ts';
import { Drag } from './drag.ts';
import { Motion } from './motion.ts';

const AT_REST: ScrollState = {
  pressed: false,
  flung: false,
  run: 'none',
  autoScroll: 'off',
  reach: ZERO,
};

function sameState(a: ScrollState, b: ScrollState): boolean {
  return a.pressed === b.pressed && a.flung === b.flung && a.run === b.run
    && a.autoScroll === b.autoScroll && same(a.reach, b.reach);
}

export class Machine {
  readonly #motion: Motion;
  readonly #drag: Drag;
  /** The last state reported of each container that was not at rest. */
  #reported = new Map<number, ScrollState>();
  #applied = 0;

  constructor(devicePixelRatio: number) {
    this.#motion = new Motion(devicePixelRatio);
    this.#drag = new Drag(this.#motion);
  }

  /** One physical pixel is where a motion counts as at rest. */
  setDevicePixelRatio(devicePixelRatio: number): void {
    this.#motion.setDevicePixelRatio(devicePixelRatio);
  }

  update({ removed, containers, commands }: ScrollUpdate): void {
    const motion = this.#motion;
    for (const id of removed) {
      motion.remove(id);
      this.#reported.delete(id);
    }
    const touched = new Set<number>();
    for (const container of containers) {
      motion.store(container);
      touched.add(container.id);
    }
    for (const { number, id, action } of commands) {
      this.#applied = number;
      if (!motion.has(id)) continue;
      motion.apply(id, action);
      touched.add(id);
    }
    for (const id of touched) motion.fit(id);
  }

  takeReports(): ScrollReports {
    const motion = this.#motion;
    const notes = new Map(motion.takeNotes().map((note) => [note.id, note]));
    const last = this.#reported;
    this.#reported = new Map();
    const { gestures } = this.#drag;
    const reports: ScrollReport[] = [];
    const ids = new Set([
      ...notes.keys(),
      ...motion.movingContainers(),
      ...last.keys(),
    ]);
    for (const id of ids) {
      if (!motion.has(id)) continue;
      const state = motion.state(id, gestures);
      const note = notes.get(id);
      if (
        note !== undefined || !sameState(state, last.get(id) ?? AT_REST)
      ) {
        reports.push({
          id,
          offset: motion.offset(id),
          delta: note?.delta ?? ZERO,
          ended: note?.ended ?? false,
          userMoved: note?.userMoved ?? false,
          state,
        });
      }
      if (!sameState(state, AT_REST)) this.#reported.set(id, state);
    }
    return { reports, applied: this.#applied };
  }

  /** 0, 0 for a container the machine does not have. */
  offset(id: number): Vector {
    return this.#motion.offset(id);
  }

  /** The period of a circular axis of `id`. */
  wrapPeriod(id: number, axis: Axis): number | undefined {
    return this.#motion.wrapPeriod(id, axis);
  }

  /** `chain`: the containers over the target, the nearest first. */
  pointerDown(
    chain: readonly number[],
    pointer: number,
    position: Vector,
    now: number,
    drags: boolean,
  ): PointerAnswer {
    return this.#drag.down(chain, pointer, position, now, drags);
  }

  pointerMove(
    pointer: number,
    position: Vector,
    now: number,
    prevented: boolean,
  ): PointerAnswer {
    return this.#drag.move(pointer, position, now, prevented);
  }

  pointerUp(pointer: number, now: number): PointerAnswer {
    return this.#drag.end(pointer, now, false);
  }

  pointerCancel(pointer: number, now: number): PointerAnswer {
    return this.#drag.end(pointer, now, true);
  }

  wheel(
    chain: readonly number[],
    delta: Vector,
    unit: WheelUnit,
    now: number,
  ): WheelAnswer {
    return this.#drag.wheel(chain, delta, unit, now);
  }

  /** The browser moved `id` to `offset`; `atRest` when that move is over. */
  adoptOffset(id: number, offset: Vector, atRest: boolean): void {
    this.#motion.adoptOffset(id, offset, atRest);
  }

  /** Moves everything to the time `now`; whether to call again. */
  advance(now: number): boolean {
    return this.#motion.advance(now);
  }

  moves(): boolean {
    return this.#motion.moves();
  }
}
