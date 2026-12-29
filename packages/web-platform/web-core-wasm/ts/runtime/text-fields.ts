// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The controls of a view's text fields: which node has which control
// (`ts/text-control.ts`), what the applier hands them, and their reports with
// the node's number, for the engine.

import { Kind } from '../ops.ts';
import type { FieldSink } from '../applier.ts';
import { TextControl } from '../text-control.ts';
import type { FieldReport } from './protocol.ts';

export class TextFields implements FieldSink {
  readonly #report: (id: number, report: FieldReport) => void;
  readonly #controls = new Map<number, TextControl>();

  constructor(report: (id: number, report: FieldReport) => void) {
    this.#report = report;
  }

  /** Node `id` has the element of `kind`, or none any more. */
  elementChanged(
    id: number,
    element: HTMLElement | undefined,
    kind: Kind | undefined,
  ): void {
    if (kind === Kind.LineControl || kind === Kind.AreaControl) {
      const control = new TextControl(
        element as HTMLInputElement | HTMLTextAreaElement,
        (report) => {
          if (this.#controls.get(id) === control) this.#report(id, report);
        },
      );
      this.#controls.set(id, control);
    } else if (kind === undefined) {
      this.#controls.get(id)?.dispose();
      this.#controls.delete(id);
    }
  }

  setValue(
    id: number,
    value: string,
    start: number,
    end: number,
    version: number,
    seen: number,
  ): void {
    this.#controls.get(id)?.setValue(value, start, end, { version, seen });
  }

  setSelection(
    id: number,
    start: number,
    end: number,
    version: number,
    seen: number,
  ): void {
    this.#controls.get(id)?.setSelection(start, end, { version, seen });
  }

  /** A rule of node `id`'s field changed, or a parameter of another element. */
  parameterChanged(id: number, name: string, value: string | null): void {
    this.#controls.get(id)?.parameterChanged(name, value);
  }

  setFocused(id: number, focused: boolean): void {
    this.#controls.get(id)?.setFocused(focused);
  }

  dispose(): void {
    for (const control of this.#controls.values()) control.dispose();
    this.#controls.clear();
  }
}
