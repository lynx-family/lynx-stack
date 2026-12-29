// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Runs the scroll machine of one view (`machine/scroll-machine.ts`): it decides
// where each scroll container is, on this thread, and `scrollers.ts` writes that
// to the elements. The document in the engine's Worker is told afterwards.
//
// Three things move a container, and each ends in the same step (`#take`): the
// machine's reports are taken, the offsets in them written, and their flat form
// (`machine/wire.ts`) kept for the Worker.
// - Input (`runtime/scroll-input.ts`) and a move the browser made call the
//   machine through `drive`, so an offset is written before the listener of the
//   event returns.
// - An animation frame advances what moves by itself. Frames are asked for only
//   while the machine has something to move or an array is kept.
// - A flush has the data of the containers and the commands of the document.
//   They are staged where their ops stand and given in one `commit` after the
//   last op, when every box is in place, because a command is to be read with
//   the data of its flush. The items of a circular container are laid out
//   between the commit and the writes: they make the room a write needs. A
//   flush with nothing for the machine calls it only for an offset an element
//   lost, so a view without a scroll container has no machine.
//
// The arrays reach the Worker in the order they were taken: once a frame, before
// any other message of the view, so that an event the card hears finds
// the offsets the user saw, and at the end of a press. Those of a flush go at
// once, also when they name no container: the document waits for the number of
// the last command that was applied.

import { isMoving } from './machine/data.ts';
import { ScrollMachine } from './machine/scroll-machine.ts';
import { encodeReports, readCommand, readContainer } from './machine/wire.ts';
import { Scrollers } from './scrollers.ts';

export class ScrollDriver {
  readonly #scrollers: Scrollers;
  readonly #post: (reports: Float64Array[]) => void;
  #ratio: number;
  #made: ScrollMachine | undefined;
  /** The containers whose data the flush brought. */
  readonly #staged = new Set<number>();
  /** Whether the flush has something for the machine. */
  #commits = false;
  #kept: Float64Array[] = [];
  #frame: number | undefined;

  constructor(
    container: ParentNode,
    devicePixelRatio: number,
    post: (reports: Float64Array[]) => void,
  ) {
    this.#ratio = devicePixelRatio;
    this.#post = post;
    this.#scrollers = new Scrollers(container, (id, { left, top }, atRest) => {
      this.drive((machine) => {
        machine.adoptOffset(id, { x: left, y: top }, atRest);
      });
    });
  }

  setDevicePixelRatio(ratio: number): void {
    this.#ratio = ratio;
    this.#made?.setDevicePixelRatio(ratio);
  }

  /** `SetScrollContainer`: `axes` are those the machine takes input for at `element` or above it. */
  container(
    id: number,
    element: HTMLElement,
    axes: string,
    data: Uint32Array,
  ): void {
    this.#scrollers.track(id, element, axes);
    this.#machine.stageContainer(readContainer(id, data));
    this.#staged.add(id);
    this.#commits = true;
  }

  /** `ScrollCommand`, whose container need not exist: the document waits for its number. */
  command(command: Uint32Array): void {
    this.#machine.stageCommand(readCommand(command));
    this.#commits = true;
  }

  /** Before `element` leaves its place in the document. */
  moving(element: HTMLElement): void {
    if (element.isConnected) this.#scrollers.moving(element);
  }

  /** Node `id` scrolls no longer. */
  removed(id: number): void {
    if (!this.#scrollers.untrack(id)) return;
    this.#staged.delete(id);
    this.#machine.stageRemoved(id);
    this.#commits = true;
  }

  afterFlush(): void {
    if (!this.#commits) {
      this.#show([]);
      return;
    }
    this.#commits = false;
    const machine = this.#machine;
    const moved = machine.commit();
    for (const id of this.#staged) {
      this.#scrollers.wrap(
        id,
        machine.wrapPeriod(id, 'x') ?? 0,
        machine.wrapPeriod(id, 'y') ?? 0,
      );
    }
    this.#staged.clear();
    this.#show(moved);
    if (this.#take(machine)) this.postReports();
    this.#wake(machine);
  }

  /** The scroll containers `element` is in, itself included, as the machine takes them: the nearest first. */
  chainOf(element: HTMLElement): number[] {
    return this.#scrollers.chainOf(element);
  }

  /** Makes one call into the machine and shows what it moved. */
  drive<Answer>(call: (machine: ScrollMachine) => Answer): Answer {
    const machine = this.#machine;
    const answer = call(machine);
    this.#take(machine);
    this.#wake(machine);
    return answer;
  }

  /** Posts the reports that are kept: before each message of the view, and at the end of a press. */
  postReports(): void {
    if (this.#kept.length === 0) return;
    const reports = this.#kept;
    this.#kept = [];
    this.#post(reports);
  }

  /** Ends the machine; the containers stay where they are. */
  dispose(): void {
    if (this.#frame !== undefined) cancelAnimationFrame(this.#frame);
    this.#frame = undefined;
    this.#kept = [];
    this.#scrollers.dispose();
    this.#made = undefined;
  }

  get #machine(): ScrollMachine {
    this.#made ??= new ScrollMachine(this.#ratio);
    return this.#made;
  }

  /** Writes the offsets of `moved` and of the containers that lost theirs. The machine is asked for no other. */
  #show(moved: Iterable<number>): void {
    this.#scrollers.afterFlush(moved, (id) => {
      const { x, y } = this.#machine.offset(id);
      return { left: x, top: y };
    });
  }

  /** Whether there were reports. */
  #take(machine: ScrollMachine): boolean {
    const news = machine.takeNews();
    if (news === undefined) return false;
    for (const { id, offset: { x, y }, state } of news.reports) {
      this.#scrollers.write(id, { left: x, top: y }, isMoving(state));
    }
    this.#kept.push(encodeReports(news));
    return true;
  }

  #wake(machine: ScrollMachine): void {
    if (this.#frame !== undefined) return;
    if (this.#kept.length === 0 && !machine.moves()) return;
    this.#frame = requestAnimationFrame((now) => {
      this.#frame = undefined;
      machine.advance(now / 1000);
      this.#take(machine);
      this.postReports();
      this.#wake(machine);
    });
  }
}
