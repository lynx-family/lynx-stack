// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Pointer and wheel input that scrolls.
//
// The caller reports each press with the scroll containers over the node it hit,
// nearest first, with the time and the position in CSS pixels, and each answer
// says what the sequence did so far. Nothing here tests a point against a box.
//
// Whether the press may drag is the caller's to say: a touch and a pen always
// do, a mouse when the runtime allows it and not from selectable text, where its
// drag selects, and no pointer whose down was prevented. A press that may not
// still stops what the user's own input left moving.
//
// A press looks for a container the user can scroll on either axis. It scrolls
// nothing until it moved more than `DRAG_SLOP`, and the slop is taken off the
// first step. Each step then runs through the scroll chain from that container.
//
// The travel that passes the slop decides an axis lock for the sequence: the
// longer axis, unless only the other one has a container that can move. There is
// no lock when one container is the nearest for both axes.
//
// What a sequence gives:
// - `tracked`: the press is held here, so the runtime passes on its moves and its
//   end.
// - `consumed`: a step of it moved something. It is a scroll from then on, so the
//   page's press state ends and there is no tap. Movement that scrolled nothing
//   leaves both alone.
// - `stopped`: the press came down on a container that the user's own input had
//   left moving, and stopped it. There is no tap either. A container that a
//   request moves is not stopped, and the tap is delivered; the first step that
//   moves something takes that motion over.
//
// A move whose default a listener prevented scrolls nothing, and the next one
// starts from where it left the pointer. A cancel is no release: it leaves no
// fling, and what the press held only settles.
//
// A wheel event belongs to the axis it turns further on, the vertical one in a
// tie. When a container claims that axis (`chain.ts`) the event is the machine's
// with both its components, whether or not it moves something; else it is the
// page's around the view, and nothing moves.
//
// The release velocity is read from every sample of the last 100 ms, and is zero
// when the pointer rested before the release. A number of samples would not do:
// moves closer together than a frame would leave a span too short to measure.

import {
  BOTH,
  isFiniteVector,
  minus,
  plus,
  same,
  type ScrollAxes,
  times,
  type Vector,
  ZERO,
} from './area.ts';
import { chainStart, chainTaker, claimedAxes } from './chain.ts';
import type { PointerAnswer, WheelAnswer, WheelUnit } from './data.ts';
import type { Motion } from './motion.ts';

const DRAG_SLOP = 8;

const WHEEL_LINE_PX = 16;

const VELOCITY_WINDOW_SECONDS = 0.1;

const VELOCITY_MIN_SPAN_SECONDS = 0.005;

const NOTHING: PointerAnswer = {
  tracked: false,
  consumed: false,
  stopped: false,
};

class DragTrack {
  #travelled = ZERO;
  /** Those within the window before the newest one, the oldest first. */
  readonly #samples: { at: number; travelled: Vector }[] = [];

  step(at: number, delta: Vector): void {
    this.#travelled = plus(this.#travelled, delta);
    while (at - (this.#samples[0]?.at ?? at) > VELOCITY_WINDOW_SECONDS) {
      this.#samples.shift();
    }
    this.#samples.push({ at, travelled: this.#travelled });
  }

  /** In CSS px per millisecond. */
  releaseVelocity(at: number): Vector {
    const oldest = this.#samples.at(0);
    const newest = this.#samples.at(-1);
    if (oldest === undefined || newest === undefined) return ZERO;
    const span = newest.at - oldest.at;
    if (
      at - newest.at > VELOCITY_WINDOW_SECONDS
      || span < VELOCITY_MIN_SPAN_SECONDS
    ) return ZERO;
    const travelled = minus(newest.travelled, oldest.travelled);
    const spanMs = span * 1000;
    return { x: travelled.x / spanMs, y: travelled.y / spanMs };
  }
}

interface Press {
  readonly pointer: number;
  readonly gesture: number;
  /** The containers a drag of it scrolls; none when it only stopped a motion. */
  readonly drags: readonly number[] | undefined;
  position: Vector;
  axes: ScrollAxes | undefined;
  answer: PointerAnswer;
  readonly track: DragTrack;
}

export class Drag {
  readonly #motion: Motion;
  #presses: Press[] = [];

  constructor(motion: Motion) {
    this.#motion = motion;
  }

  /** The gestures of the presses that have not ended. */
  get gestures(): number[] {
    return this.#presses.map(({ gesture }) => gesture);
  }

  down(
    chain: readonly number[],
    pointer: number,
    position: Vector,
    now: number,
    drags: boolean,
  ): PointerAnswer {
    this.end(pointer, now, true);
    if (!isFiniteVector(position)) return NOTHING;
    const gesture = this.#motion.nextGesture();
    const stopped = this.#motion.takeOverMotion(chain, gesture, false);
    const from = drags
      ? chainStart(this.#motion.links(chain), BOTH)
      : undefined;
    const answer = {
      tracked: stopped || from !== undefined,
      consumed: false,
      stopped,
    };
    if (answer.tracked) {
      this.#presses.push({
        pointer,
        gesture,
        drags: from === undefined ? undefined : chain.slice(from),
        position,
        axes: undefined,
        answer,
        track: new DragTrack(),
      });
    }
    return answer;
  }

  move(
    pointer: number,
    position: Vector,
    now: number,
    prevented: boolean,
  ): PointerAnswer {
    const press = this.#presses.find((held) => held.pointer === pointer);
    if (press === undefined) return NOTHING;
    this.#drag(press, position, now, prevented);
    return press.answer;
  }

  #drag(press: Press, position: Vector, now: number, prevented: boolean): void {
    const { drags: chain, gesture } = press;
    if (chain === undefined || !isFiniteVector(position)) return;
    if (prevented) {
      press.position = position;
      return;
    }
    let movement = minus(position, press.position);
    let { axes } = press;
    if (axes === undefined) {
      const distance = Math.sqrt(movement.x ** 2 + movement.y ** 2);
      if (distance <= DRAG_SLOP) return;
      axes = this.#dragAxes(chain, movement);
      movement = times(movement, (distance - DRAG_SLOP) / distance);
    }
    const step = {
      x: axes.x ? -movement.x : 0,
      y: axes.y ? -movement.y : 0,
    };
    press.axes = axes;
    press.position = position;
    press.track.step(now, step);
    const absorbed = this.#motion.moveChain(chain, step, { gesture });
    if (!same(absorbed, ZERO)) {
      this.#motion.takeOverMotion(chain, gesture, true);
      press.answer = { ...press.answer, consumed: true };
    }
  }

  end(pointer: number, now: number, cancelled: boolean): PointerAnswer {
    const press = this.#presses.find((held) => held.pointer === pointer);
    if (press === undefined) return NOTHING;
    this.#presses = this.#presses.filter((held) => held !== press);
    const { drags: chain, gesture, answer, track } = press;
    if (chain !== undefined && answer.consumed && !cancelled) {
      const velocity = track.releaseVelocity(now);
      this.#motion.releaseDrag(chain, gesture, velocity, now);
    } else {
      this.#motion.endGesture(gesture, now);
    }
    return { ...answer, tracked: false };
  }

  wheel(
    chain: readonly number[],
    delta: Vector,
    unit: WheelUnit,
    now: number,
  ): WheelAnswer {
    if (!isFiniteVector(delta) || same(delta, ZERO)) return 'no-container';
    const links = this.#motion.links(chain);
    const claimed = claimedAxes(links);
    const horizontal = Math.abs(delta.x) > Math.abs(delta.y);
    if (!(horizontal ? claimed.x : claimed.y)) return 'no-container';
    const from = chainStart(links, { x: delta.x !== 0, y: delta.y !== 0 });
    if (from === undefined) return 'at-rest';
    let step = delta;
    if (unit === 'line') step = times(delta, WHEEL_LINE_PX);
    else if (unit === 'page') {
      const { width, height } = links.find(({ index }) => index === from)!.area
        .scrollport;
      step = { x: delta.x * width, y: delta.y * height };
    }
    const moved = this.#motion.moveChain(chain.slice(from), step, {
      wheel: now,
    });
    return same(moved, ZERO) ? 'at-rest' : 'moved';
  }

  /** The axes the sequence is locked to, `travel` being the way that passed the slop. */
  #dragAxes(chain: readonly number[], travel: Vector): ScrollAxes {
    const links = this.#motion.links(chain);
    const x = chainTaker(links, 'x');
    const y = chainTaker(links, 'y');
    if (x === y) return BOTH;
    const horizontal = y === undefined
      || (x !== undefined && Math.abs(travel.x) > Math.abs(travel.y));
    return { x: horizontal, y: !horizontal };
  }
}
