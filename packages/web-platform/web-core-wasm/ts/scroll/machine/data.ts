// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What the scroll machine is told and what it says, as objects.
//
// A container is the number of its node in the UI ops. The machine knows nothing
// else of a document: `ScrollData` has every number it reads of one.
//
// `wire.ts` has the flat forms in which the document's Worker sends the
// containers and the commands and gets the reports.

import {
  AXES,
  extent,
  type ScrollArea,
  type Vector,
  withAxis,
} from './area.ts';
import { settle, settleDirected, type SnapTable } from './snap.ts';

/** `x` and `y`: the snap positions of an axis that snaps. */
export interface ScrollData {
  readonly area: ScrollArea;
  readonly x: SnapTable | undefined;
  readonly y: SnapTable | undefined;
}

/** `offset` is read only for a container the machine does not have; it is the one before the commands of the same update. */
export interface ScrollContainer {
  readonly id: number;
  readonly data: ScrollData;
  readonly offset: Vector;
}

export type ScrollAction =
  /** The document moved the content: the offset goes along, and so does what holds or moves the container. */
  | { readonly type: 'shift'; readonly by: Vector }
  /** An instant request. */
  | { readonly type: 'place'; readonly to: Vector }
  /** A smooth request. One that yields does nothing under a press, a fling or a glide that does not yield. One that keeps the speed goes on from a glide it replaces. */
  | {
    readonly type: 'glide';
    readonly to: Vector;
    readonly yieldsToPointer: boolean;
    readonly keepsSpeed: boolean;
  }
  /** `rate` in CSS px per second; 0 ends the auto-scroll. */
  | {
    readonly type: 'auto-scroll';
    readonly rate: number;
    readonly horizontal: boolean;
    readonly stopAtEdge: boolean;
  };

/** The document numbers its commands in one count. */
export interface ScrollCommand {
  readonly number: number;
  readonly id: number;
  readonly action: ScrollAction;
}

/** What one flush has for the machine. */
export interface ScrollUpdate {
  readonly removed: readonly number[];
  readonly containers: readonly ScrollContainer[];
  readonly commands: readonly ScrollCommand[];
}

/** `reach`: how far the motion of the container still goes. */
export interface ScrollState {
  readonly pressed: boolean;
  readonly flung: boolean;
  /** Whether it settles by itself or is on the way to a requested place. */
  readonly run: 'none' | 'settles' | 'requested';
  readonly autoScroll: 'off' | 'waits' | 'runs';
  readonly reach: Vector;
}

/** `delta`: how far the container moved since the last report. `ended`: a glide or an auto-scroll left it at rest. */
export interface ScrollReport {
  readonly id: number;
  readonly offset: Vector;
  readonly delta: Vector;
  readonly ended: boolean;
  readonly userMoved: boolean;
  readonly state: ScrollState;
}

/** `applied`: the number of the last command that was applied. */
export interface ScrollReports {
  readonly reports: readonly ScrollReport[];
  readonly applied: number;
}

/** What a press did so far (`drag.ts`). */
export interface PointerAnswer {
  readonly tracked: boolean;
  readonly consumed: boolean;
  readonly stopped: boolean;
}

/** `no-container`: nothing here claims the event, so it is the page's. */
export type WheelAnswer = 'no-container' | 'at-rest' | 'moved';

export type WheelUnit = 'pixel' | 'line' | 'page';

export function isMoving(state: ScrollState): boolean {
  return state.pressed || state.flung || state.run !== 'none'
    || state.autoScroll === 'runs';
}

/** Where a scroll of a container from `start` to `end` comes to rest; `directed` when it only had a direction. */
export function settled(
  data: ScrollData,
  start: Vector,
  end: Vector,
  directed: boolean,
): Vector {
  const choose = directed ? settleDirected : settle;
  let to = end;
  for (const axis of AXES) {
    const table = data[axis];
    if (table === undefined) continue;
    const port = extent(data.area.scrollport, axis);
    to = withAxis(to, axis, choose(table, start[axis], end[axis], port));
  }
  return to;
}
