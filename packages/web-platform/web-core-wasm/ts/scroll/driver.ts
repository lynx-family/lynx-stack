// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Carries out the scroll ops of a flush (`ops.ts`) on the elements the
// applier made: it holds the view's `Scrollers` and wraps the sticky boxes. The
// applier calls it where the op stands in the flush and tells it which
// elements move or go.

import type { ScrollReport } from '../runtime/protocol.ts';
import type { ScrollOp } from './ops.ts';
import { Scrollers } from './scrollers.ts';
import { placeSticky, releaseSticky, stickyWrapperOf } from './sticky.ts';

export class ScrollDriver {
  readonly #elementOf: (id: number) => HTMLElement;
  readonly #scrollers: Scrollers;

  constructor(
    container: ParentNode,
    elementOf: (id: number) => HTMLElement,
    post: (reports: ScrollReport[]) => void,
  ) {
    this.#elementOf = elementOf;
    this.#scrollers = new Scrollers(container, post);
  }

  apply(op: ScrollOp): void {
    const element = this.#elementOf(op.id);
    switch (op.type) {
      case 'track':
        this.#scrollers.track(op.id, element, op.axes);
        return;
      case 'circular':
        this.#scrollers.circular(op.id, op.axis);
        return;
      case 'offset':
        this.#scrollers.offset(op.id, op.offset, op.moving);
        return;
      case 'sticky':
        if (op.box === undefined || stickyWrapperOf(element) === element) {
          this.moving(element);
        }
        if (op.box === undefined) releaseSticky(element);
        else placeSticky(element, op.box);
        return;
    }
  }

  /** Before `element` leaves its place in the document. */
  moving(element: HTMLElement): void {
    if (element.isConnected) this.#scrollers.moving(element);
  }

  /** Node `id` scrolls no longer. */
  untrack(id: number): void {
    this.#scrollers.untrack(id);
  }

  afterFlush(): void {
    this.#scrollers.afterFlush();
  }

  dispose(): void {
    this.#scrollers.dispose();
  }
}
