// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What moves a scroll container: flings, glides, auto-scrolls and wheel
// sequences, on a clock the caller passes in.
//
// Nothing here reads a clock or sets a timer: `advance` moves everything to a
// time and says whether to call again. A shift of the document, which moved
// content under a running motion, moves the offset and by the same distance what
// holds or moves the container.
//
// A gesture is one press and the fling it leaves. It holds each container it
// moved, with the offset that one started from, until it ends; the held
// containers then settle on their snap positions. A glide either settles a
// container or carries out a request, and a request that yields gives way to one
// that does not. The two differ in who may stop them: a press stops what the
// user's own input left moving, and only a drag that moves something takes a
// requested glide over (`drag.ts`). A request for the place a glide already goes
// to leaves that glide as it is. The two targets are compared as 32-bit floats,
// since the document computes its own in those, and adds a shift to it in those.
//
// css-scroll-snap-1 §6.2 for a wheel: each event moves the offset at once and
// snaps nothing. When no event came for `WHEEL_REST_SECONDS`, the sequence ends
// and settles as one scroll with an intended direction. A move the browser made
// (a key, a focused box brought into view) is such a sequence too, whose end the
// browser reports.
//
// The container that took the last step of a drag on an axis is the one that
// snaps at the release. A snap position within one scrollport of the release is
// reached by a glide. One further away is reached by the fling, whose velocity
// is changed so that it ends there. An auto-scroll adds nothing while anything
// else moves its container, and goes on after it.
//
// A container that a glide or an auto-scroll left at rest is reported as
// `ended`: the document settles it once more, after the scroll timelines took its
// last offset. A report also says how far the motion of a container still
// reaches, for what the document shows ahead of it.

import {
  admit,
  AXES,
  type Axis,
  clamp,
  extent,
  land,
  maxOffset,
  minus,
  nearestCopy,
  plus,
  same,
  type Vector,
  withAxis,
  wrap,
  wrapPeriod,
  ZERO,
} from './area.ts';
import { driveChain, type Link } from './chain.ts';
import {
  flingDistance,
  flingTravel,
  flingVelocity,
  flingVelocityForTravel,
  glide as remainingOf,
  glideSpeed,
  glideVelocity,
  restThreshold,
} from './curves.ts';
import {
  type ScrollAction,
  type ScrollContainer,
  type ScrollData,
  type ScrollState,
  settled,
} from './data.ts';
import { settle } from './snap.ts';

const WHEEL_REST_SECONDS = 0.1;

const AUTO_SCROLL_MIN_INTERVAL_SECONDS = 1 / 80;

interface Container {
  data: ScrollData;
  offset: Vector;
}

/** What the next report says of a container, but for its state. */
interface Note {
  readonly id: number;
  delta: Vector;
  ended: boolean;
  userMoved: boolean;
}

interface Hold {
  readonly gesture: number;
  readonly id: number;
  origin: Vector;
  /** The axes on which it took the last step of the gesture. */
  readonly tookLast: { x: boolean; y: boolean };
}

interface Fling {
  readonly gesture: number;
  readonly chain: readonly number[];
  velocity: Vector;
  last: number;
}

type GlideCause = 'settle' | 'request' | 'yielding';

interface Glide {
  readonly id: number;
  readonly axis: Axis;
  cause: GlideCause;
  target: number;
  readonly displacement: number;
  readonly velocity: number;
  started: number | undefined;
  elapsed: number;
}

interface AutoScroll {
  readonly id: number;
  readonly axis: Axis;
  readonly rate: number;
  readonly stopAtEdge: boolean;
  since: number | undefined;
}

/** `last` is the time of the last event; a move of the browser has none, until it is said to be at rest. */
interface Wheel {
  readonly id: number;
  start: Vector;
  last: number | undefined;
}

/** What makes a step through a chain: a press or its fling, by its number, or a wheel event, by its time. */
type MovedBy = { readonly gesture: number } | { readonly wheel: number };

function elapsedSeconds(from: number, to: number): number {
  return Math.max(to - from, 0);
}

export class Motion {
  #threshold: number;
  readonly #containers = new Map<number, Container>();
  #gestures = 0;
  #holds: Hold[] = [];
  #flings: Fling[] = [];
  #glides: Glide[] = [];
  #autoScrolls: AutoScroll[] = [];
  #wheels: Wheel[] = [];
  #notes: Note[] = [];

  constructor(devicePixelRatio: number) {
    this.#threshold = restThreshold(devicePixelRatio);
  }

  setDevicePixelRatio(devicePixelRatio: number): void {
    this.#threshold = restThreshold(devicePixelRatio);
  }

  has(id: number): boolean {
    return this.#containers.has(id);
  }

  offset(id: number): Vector {
    return this.#containers.get(id)?.offset ?? ZERO;
  }

  wrapPeriod(id: number, axis: Axis): number | undefined {
    const container = this.#containers.get(id);
    return container === undefined
      ? undefined
      : wrapPeriod(container.data.area, axis);
  }

  /** The containers of `chain` that still are some. */
  links(chain: readonly number[]): Link[] {
    return chain.flatMap((id, index) => {
      const container = this.#containers.get(id);
      return container === undefined
        ? []
        : [{ index, area: container.data.area }];
    });
  }

  store({ id, data, offset }: ScrollContainer): void {
    const held = this.#containers.get(id);
    if (held === undefined) this.#containers.set(id, { data, offset });
    else held.data = data;
  }

  /** A press and a fling keep `id` in their lists, where it is skipped. */
  remove(id: number): void {
    const others = (moved: { readonly id: number }): boolean => moved.id !== id;
    this.#containers.delete(id);
    this.#holds = this.#holds.filter(others);
    this.#glides = this.#glides.filter(others);
    this.#autoScrolls = this.#autoScrolls.filter(others);
    this.#wheels = this.#wheels.filter(others);
    this.#notes = this.#notes.filter(others);
  }

  takeNotes(): Note[] {
    const notes = this.#notes;
    this.#notes = [];
    return notes;
  }

  #note(id: number): Note {
    let note = this.#notes.find((known) => known.id === id);
    if (note === undefined) {
      note = { id, delta: ZERO, ended: false, userMoved: false };
      this.#notes.push(note);
    }
    return note;
  }

  /** Takes the offset of `id` and the ends of its glides into the range, once for all commands of an update. */
  fit(id: number): void {
    const container = this.#containers.get(id);
    if (container === undefined) return;
    const { area } = container.data;
    const admitted = admit(area, container.offset);
    const moved = !same(admitted, container.offset);
    container.offset = admitted;
    const max = maxOffset(area);
    for (const glide of this.#glides) {
      if (glide.id !== id || wrapPeriod(area, glide.axis) !== undefined) {
        continue;
      }
      glide.target = clamp(glide.target, 0, max[glide.axis]);
    }
    if (moved) this.#note(id);
  }

  advance(now: number): boolean {
    this.#advanceFlings(now);
    this.#advanceGlides(now);
    this.#advanceAutoScrolls(now);
    this.#advanceWheels(now);
    return this.moves();
  }

  moves(): boolean {
    return this.#flings.length > 0 || this.#glides.length > 0
      || this.#wheels.length > 0
      || this.#autoScrolls.some((run) => this.#runs(run));
  }

  /** The browser moved `id` to `offset`; `atRest` when that move is over. */
  adoptOffset(id: number, offset: Vector, atRest: boolean): void {
    const container = this.#containers.get(id);
    if (container === undefined) return;
    const from = container.offset;
    const admitted = admit(container.data.area, offset);
    if (!same(admitted, from)) {
      this.#stopFlingsThrough(id);
      this.#note(id).userMoved = true;
      this.#turnWheel(id, from, undefined);
      this.#place(id, admitted);
      this.#moveContainer(id, admitted);
    }
    if (atRest) {
      const index = this.#wheels.findIndex((wheel) =>
        wheel.id === id && wheel.last === undefined
      );
      const [adopted] = index === -1 ? [] : this.#wheels.splice(index, 1);
      if (adopted !== undefined) this.#endWheel(adopted, undefined);
    }
  }

  /** Carries out a command of the document. The offset is not clamped here (`fit`). */
  apply(id: number, action: ScrollAction): void {
    switch (action.type) {
      case 'shift':
        this.#shift(id, action.by);
        return;
      case 'place': {
        this.#stopFlingsThrough(id);
        this.#wheels = this.#wheels.filter((wheel) => wheel.id !== id);
        this.#place(id, action.to);
        const container = this.#containers.get(id);
        if (container !== undefined) container.offset = action.to;
        this.#notes = this.#notes.filter((note) => note.id !== id);
        return;
      }
      case 'glide':
        this.#requestGlide(
          id,
          action.to,
          action.yieldsToPointer,
          action.keepsSpeed,
        );
        return;
      case 'auto-scroll': {
        const { rate, horizontal, stopAtEdge } = action;
        this.#autoScrolls = this.#autoScrolls.filter((run) => run.id !== id);
        if (rate === 0) return;
        const axis = horizontal ? 'x' : 'y';
        this.#autoScrolls.push({
          id,
          axis,
          rate,
          stopAtEdge,
          since: undefined,
        });
      }
    }
  }

  #shift(id: number, by: Vector): void {
    const container = this.#containers.get(id);
    if (container === undefined) return;
    const to = plus(container.offset, by);
    const wrapped = wrap(container.data.area, to);
    container.offset = wrapped;
    this.#shiftMotion(id, plus(by, minus(wrapped, to)));
  }

  #shiftMotion(id: number, by: Vector): void {
    for (const hold of this.#holds) {
      if (hold.id === id) hold.origin = plus(hold.origin, by);
    }
    for (const glide of this.#glides) {
      if (glide.id === id) glide.target += by[glide.axis];
    }
    for (const wheel of this.#wheels) {
      if (wheel.id === id) wheel.start = plus(wheel.start, by);
    }
  }

  /** The containers whose state can differ from that of one at rest. One can be named more than once. */
  movingContainers(): number[] {
    return [
      ...this.#holds.map(({ id }) => id),
      ...this.#glides.map(({ id }) => id),
      ...this.#autoScrolls.map(({ id }) => id),
      ...this.#wheels.map(({ id }) => id),
      ...this.#flings.flatMap(({ chain }) => chain),
    ];
  }

  /** The state of `id`, `gestures` being those of the presses that have not ended. */
  state(id: number, gestures: readonly number[]): ScrollState {
    const heldBy = (gesture: number): boolean =>
      this.#holds.some((hold) => hold.id === id && hold.gesture === gesture);
    const glides = this.#glides.filter((glide) => glide.id === id);
    const run = this.#autoScrolls.find((running) => running.id === id);
    return {
      pressed: gestures.some(heldBy),
      flung: this.#flings.some(({ gesture }) => heldBy(gesture)),
      run: glides.some(({ cause }) => cause === 'request')
        ? 'requested'
        : (glides.length > 0 || this.#isWheeling(id) ? 'settles' : 'none'),
      autoScroll: run === undefined
        ? 'off'
        : (this.#runs(run) ? 'runs' : 'waits'),
      reach: this.#reach(id),
    };
  }

  #reach(id: number): Vector {
    const container = this.#containers.get(id);
    if (container === undefined) return ZERO;
    const { data: { area }, offset } = container;
    const fling = this.#flings.find(({ chain }) => chain.includes(id));
    const max = maxOffset(area);
    const along = (axis: Axis): number => {
      if (wrapPeriod(area, axis) !== undefined) return 0;
      const glide = this.#glides.find((running) =>
        running.id === id && running.axis === axis
      );
      const travel = fling === undefined
        ? 0
        : flingTravel(fling.velocity[axis]);
      const end = glide === undefined ? offset[axis] + travel : glide.target;
      return clamp(end, 0, max[axis]) - offset[axis];
    };
    return { x: along('x'), y: along('y') };
  }

  /** A number for the gesture of a press that begins. */
  nextGesture(): number {
    this.#gestures += 1;
    return this.#gestures;
  }

  #isHeld(id: number): boolean {
    return this.#holds.some((hold) => hold.id === id);
  }

  #isWheeling(id: number): boolean {
    return this.#wheels.some((wheel) => wheel.id === id);
  }

  #isMoved(id: number): boolean {
    return this.#isHeld(id) || this.#glides.some((glide) => glide.id === id)
      || this.#isWheeling(id);
  }

  #hold(gesture: number, id: number, origin: Vector): void {
    const held = this.#holds.some((hold) =>
      hold.gesture === gesture && hold.id === id
    );
    if (held) return;
    this.#holds.push({
      gesture,
      id,
      origin,
      tookLast: { x: false, y: false },
    });
  }

  #takeStep(gesture: number, id: number, step: Vector): void {
    for (const hold of this.#holds) {
      if (hold.gesture !== gesture) continue;
      for (const axis of AXES) {
        if (step[axis] !== 0) hold.tookLast[axis] = hold.id === id;
      }
    }
  }

  #turnWheel(id: number, start: Vector, at: number | undefined): void {
    const wheel = this.#wheels.find((turning) => turning.id === id);
    if (wheel === undefined) this.#wheels.push({ id, start, last: at });
    else wheel.last = at;
  }

  #moveContainer(id: number, to: Vector): void {
    const container = this.#containers.get(id);
    if (container === undefined) return;
    const landing = land(container.data.area, container.offset, to);
    container.offset = landing.offset;
    if (!same(landing.wrapped, ZERO)) this.#shiftMotion(id, landing.wrapped);
    if (!same(landing.travelled, ZERO)) {
      const note = this.#note(id);
      note.delta = plus(note.delta, landing.travelled);
    }
  }

  /** Scrolls `chain` by `delta` and answers what its containers took of it. */
  moveChain(chain: readonly number[], delta: Vector, by: MovedBy): Vector {
    const links = this.links(chain);
    const areas = links.map(({ area }) => area);
    return driveChain(areas, delta, (at, admitted) => {
      const { index, area } = links[at]!;
      const id = chain[index]!;
      const offset = this.offset(id);
      const max = maxOffset(area);
      let to = offset;
      let absorbed = ZERO;
      for (const axis of AXES) {
        const sum = offset[axis] + admitted[axis];
        const end = wrapPeriod(area, axis) === undefined
          ? clamp(sum, 0, max[axis])
          : sum;
        to = withAxis(to, axis, end);
        // Taken whole, so that no rounding of the difference goes up the chain.
        absorbed = withAxis(
          absorbed,
          axis,
          Object.is(end, sum) ? admitted[axis] : end - offset[axis],
        );
      }
      if (same(to, offset)) return ZERO;
      if ('gesture' in by) {
        this.#hold(by.gesture, id, offset);
        this.#takeStep(by.gesture, id, minus(to, offset));
        this.#wheels = this.#wheels.filter((wheel) => wheel.id !== id);
      } else {
        this.#glides = this.#glides.filter((glide) => glide.id !== id);
        this.#turnWheel(id, offset, by.wheel);
      }
      this.#note(id).userMoved = true;
      this.#moveContainer(id, to);
      return absorbed;
    });
  }

  /** Stops what moves the containers of `chain` and holds them for `gesture`, requested glides only when `requested`. Whether anything was stopped. */
  takeOverMotion(
    chain: readonly number[],
    gesture: number,
    requested: boolean,
  ): boolean {
    const taken: number[] = [];
    this.#glides = this.#glides.filter(({ id, cause }) => {
      const stops = chain.includes(id) && (requested || cause === 'settle');
      if (stops) taken.push(id);
      return !stops;
    });
    this.#flings = this.#flings.filter((fling) => {
      const from = fling.chain[0];
      const stops = (from !== undefined && chain.includes(from))
        || this.#holds.some((hold) =>
          hold.gesture === fling.gesture && chain.includes(hold.id)
        );
      if (stops) {
        this.#holds = this.#holds.filter((hold) => {
          const held = hold.gesture === fling.gesture;
          if (held) taken.push(hold.id);
          return !held;
        });
      }
      return !stops;
    });
    for (const id of taken) {
      this.#hold(gesture, id, this.offset(id));
      this.#note(id).userMoved = true;
    }
    return taken.length > 0;
  }

  /** Lets go of what `gesture` holds, which settles unless another gesture holds it too. */
  endGesture(gesture: number, now: number | undefined): void {
    const held = this.#holds.filter((hold) => hold.gesture === gesture);
    this.#holds = this.#holds.filter((hold) => hold.gesture !== gesture);
    for (const { id, origin } of held) {
      if (!this.#isHeld(id)) this.#settle(id, origin, false, now);
    }
  }

  #settle(
    id: number,
    start: Vector,
    directed: boolean,
    now: number | undefined,
  ): void {
    const container = this.#containers.get(id);
    if (container === undefined) return;
    const to = settled(container.data, start, container.offset, directed);
    this.#glideTo(id, to, 'settle', ZERO, now);
  }

  #settleAtRest(id: number): void {
    const runs = this.#autoScrolls.some((run) => run.id === id);
    if (!this.#isMoved(id) && !runs) this.#note(id).ended = true;
  }

  #glideTo(
    id: number,
    to: Vector,
    cause: GlideCause,
    velocity: Vector,
    now: number | undefined,
  ): void {
    const offset = this.offset(id);
    let written = offset;
    for (const axis of AXES) {
      const displacement = offset[axis] - to[axis];
      if (
        displacement === 0
        || this.#glides.some((glide) => glide.id === id && glide.axis === axis)
      ) continue;
      if (Math.abs(displacement) < this.#threshold) {
        written = withAxis(written, axis, to[axis]);
        continue;
      }
      this.#glides.push({
        id,
        axis,
        cause,
        target: to[axis],
        displacement,
        velocity: glideVelocity(displacement, velocity[axis]),
        started: now,
        elapsed: 0,
      });
    }
    if (!same(written, offset)) this.#moveContainer(id, written);
  }

  /** The drag of `gesture` through `chain` was let go at `velocity`, in CSS px per millisecond. */
  releaseDrag(
    chain: readonly number[],
    gesture: number,
    velocity: Vector,
    now: number,
  ): void {
    let aimed = velocity;
    for (const axis of AXES) {
      const speed = this.#releaseOntoPosition(gesture, axis, aimed[axis], now);
      if (speed !== undefined) aimed = withAxis(aimed, axis, speed);
    }
    this.#keepFling({ gesture, chain, velocity: aimed, last: now }, now);
  }

  /** The velocity of the fling on `axis` where the container that took the last step snaps: 0 when a glide takes it there. */
  #releaseOntoPosition(
    gesture: number,
    axis: Axis,
    velocity: number,
    now: number,
  ): number | undefined {
    const hold = this.#holds.find((held) =>
      held.gesture === gesture && held.tookLast[axis]
    );
    if (hold === undefined) return undefined;
    const { id, origin } = hold;
    const container = this.#containers.get(id);
    const table = container?.data[axis];
    if (container === undefined || table === undefined) return undefined;
    const { data: { area }, offset } = container;
    const at = offset[axis];
    let predicted = at + flingTravel(velocity);
    if (wrapPeriod(area, axis) === undefined) {
      predicted = clamp(predicted, 0, maxOffset(area)[axis]);
    }
    const port = extent(area.scrollport, axis);
    const target = settle(table, origin[axis], predicted, port);
    const distance = Math.abs(target - at);
    if (distance < this.#threshold) return 0;
    if (velocity !== 0 && distance > port) {
      return flingVelocityForTravel(target - at);
    }
    this.#glideTo(
      id,
      withAxis(offset, axis, target),
      'settle',
      withAxis(ZERO, axis, velocity * 1000),
      now,
    );
    return 0;
  }

  #keepFling(fling: Fling, now: number): void {
    for (const axis of AXES) {
      if (Math.abs(flingTravel(fling.velocity[axis])) < this.#threshold) {
        fling.velocity = withAxis(fling.velocity, axis, 0);
      }
    }
    if (same(fling.velocity, ZERO)) this.endGesture(fling.gesture, now);
    else this.#flings.push(fling);
  }

  #advanceFlings(now: number): void {
    const flings = this.#flings;
    this.#flings = [];
    for (const fling of flings) {
      const elapsedMs = elapsedSeconds(fling.last, now) * 1000;
      fling.last = now;
      const { x, y } = fling.velocity;
      const delta = {
        x: flingDistance(x, elapsedMs),
        y: flingDistance(y, elapsedMs),
      };
      fling.velocity = {
        x: flingVelocity(x, elapsedMs),
        y: flingVelocity(y, elapsedMs),
      };
      if (!same(delta, ZERO)) {
        const absorbed = this.moveChain(fling.chain, delta, fling);
        for (const axis of AXES) {
          if (delta[axis] !== 0 && absorbed[axis] === 0) {
            fling.velocity = withAxis(fling.velocity, axis, 0);
          }
        }
      }
      this.#keepFling(fling, now);
    }
  }

  #advanceGlides(now: number): void {
    const landed: number[] = [];
    let index = 0;
    for (;;) {
      const glide = this.#glides[index];
      if (glide === undefined) break;
      glide.started ??= now;
      glide.elapsed = elapsedSeconds(glide.started, now);
      const { id, axis, displacement, velocity, elapsed, target } = glide;
      const remaining = remainingOf(displacement, velocity, elapsed);
      const done = Math.abs(remaining) < this.#threshold;
      if (done) {
        this.#glides.splice(index, 1);
        landed.push(id);
      } else {
        index += 1;
      }
      const at = done ? target : target + remaining;
      this.#moveContainer(id, withAxis(this.offset(id), axis, at));
    }
    for (const id of landed) this.#settleAtRest(id);
  }

  #advanceWheels(now: number): void {
    const ended: Wheel[] = [];
    this.#wheels = this.#wheels.filter((wheel) => {
      wheel.last ??= now;
      const ends = now - wheel.last >= WHEEL_REST_SECONDS;
      if (ends) ended.push(wheel);
      return !ends;
    });
    for (const wheel of ended) this.#endWheel(wheel, now);
  }

  #endWheel({ id, start }: Wheel, now: number | undefined): void {
    if (!this.#isMoved(id)) this.#settle(id, start, true, now);
  }

  #stopFlingsThrough(id: number): void {
    const through = this.#flings.filter(({ chain }) => chain.includes(id));
    for (const { gesture } of through) {
      this.#flings = this.#flings.filter((fling) => fling.gesture !== gesture);
      this.#holds = this.#holds.filter((hold) =>
        hold.gesture !== gesture || hold.id !== id
      );
      this.endGesture(gesture, undefined);
    }
  }

  #place(id: number, to: Vector): void {
    this.#glides = this.#glides.filter((glide) => glide.id !== id);
    for (const hold of this.#holds) {
      if (hold.id === id) hold.origin = to;
    }
  }

  #requestGlide(
    id: number,
    target: Vector,
    yieldsToPointer: boolean,
    keepsSpeed: boolean,
  ): void {
    const requested = this.#glides.some((glide) =>
      glide.id === id && glide.cause === 'request'
    );
    if (yieldsToPointer && (this.#isHeld(id) || requested)) return;
    const cause = yieldsToPointer ? 'yielding' : 'request';
    this.#stopFlingsThrough(id);
    this.#wheels = this.#wheels.filter((wheel) => wheel.id !== id);
    const container = this.#containers.get(id);
    if (container === undefined) return;
    const { data, offset } = container;
    const to = nearestCopy(
      data.area,
      offset,
      settled(data, target, target, false),
    );
    let speed = ZERO;
    let since: number | undefined;
    this.#glides = this.#glides.filter((glide) => {
      const { axis, displacement, velocity, elapsed, started } = glide;
      const replaced = glide.id === id
        && !Object.is(Math.fround(glide.target), Math.fround(to[axis]));
      if (replaced && keepsSpeed) {
        speed = withAxis(
          speed,
          axis,
          glideSpeed(displacement, velocity, elapsed),
        );
        since = started === undefined ? undefined : started + elapsed;
      }
      return !replaced;
    });
    for (const glide of this.#glides) {
      if (glide.id === id) glide.cause = cause;
    }
    this.#glideTo(id, to, cause, speed, since);
    if (keepsSpeed) return;
    const note = this.#notes.find((known) => known.id === id);
    if (note !== undefined) note.userMoved = false;
  }

  /** How far the auto-scroll can still go; none while anything else moves its container. */
  #room({ id, axis, rate }: AutoScroll): number | undefined {
    const container = this.#containers.get(id);
    if (container === undefined || this.#isMoved(id)) return undefined;
    const { data: { area }, offset } = container;
    if (wrapPeriod(area, axis) !== undefined) return Infinity;
    return rate > 0 ? maxOffset(area)[axis] - offset[axis] : offset[axis];
  }

  #runs(run: AutoScroll): boolean {
    return (this.#room(run) ?? 0) > 0;
  }

  #advanceAutoScrolls(now: number): void {
    const runs = this.#autoScrolls;
    this.#autoScrolls = [];
    this.#autoScrolls = runs.filter((run) => {
      const goesOn = this.#advanceAutoScroll(run, now);
      if (!goesOn) this.#settleAtRest(run.id);
      return goesOn;
    });
  }

  #advanceAutoScroll(run: AutoScroll, now: number): boolean {
    const { id, axis, rate, stopAtEdge, since } = run;
    const room = this.#room(run);
    if (room === undefined) {
      run.since = undefined;
      return true;
    }
    if (room <= 0) {
      run.since = undefined;
      return !stopAtEdge;
    }
    if (since === undefined) {
      run.since = now;
      return true;
    }
    const travel = Math.abs(rate) * elapsedSeconds(since, now);
    if (
      now - since < AUTO_SCROLL_MIN_INTERVAL_SECONDS || travel < this.#threshold
    ) {
      return true;
    }
    const offset = this.offset(id);
    const step = Math.min(travel, room);
    const to = offset[axis] + (rate < 0 ? -step : step);
    this.#moveContainer(id, withAxis(offset, axis, to));
    run.since = now;
    return travel < room || !stopAtEdge;
  }
}
