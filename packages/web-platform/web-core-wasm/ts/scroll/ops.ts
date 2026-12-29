// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The UI ops of the scroll containers and the sticky boxes, as
// `src/ops/scroll.rs` writes them. `ts/ops.ts` checks a record's length against
// `SCROLL_OPERANDS` and passes the op on as one object. `driver.ts` carries them
// out.
//
// What a container is and what a command asks for is read by `machine/wire.ts`:
// their words are handed on as they are. Of a container the page reads its id
// and the claimed axes, which stand before those words.

import type { StickyBox, StickyRect } from './sticky.ts';

export const ScrollOpcode = {
  SetScrollContainer: 16,
  ScrollCommand: 17,
  SetSticky: 19,
  ClearSticky: 20,
} as const;

/** The operand words each has at least; the snap tables of a container come after these. */
export const SCROLL_OPERANDS: Readonly<Partial<Record<number, number>>> = {
  [ScrollOpcode.SetScrollContainer]: 9,
  [ScrollOpcode.ScrollCommand]: 6,
  [ScrollOpcode.SetSticky]: 14,
  [ScrollOpcode.ClearSticky]: 1,
};

export type ScrollOp =
  /** `axes`: those the machine takes input for at the node or at a container above it. */
  | {
    type: 'container';
    id: number;
    axes: '' | 'x' | 'y' | 'xy';
    data: Uint32Array;
  }
  | { type: 'command'; command: Uint32Array }
  | { type: 'sticky'; id: number; box: StickyBox | undefined };

/** The op of opcode `code` whose operands are the words from `o` to `end` of `w`, which `f` reads as floats. */
export function readScrollOp(
  code: number,
  w: Uint32Array,
  f: Float32Array,
  o: number,
  end: number,
): ScrollOp {
  const id = w[o]!;
  const rect = (at: number): StickyRect => ({
    left: f[at]!,
    top: f[at + 1]!,
    width: f[at + 2]!,
    height: f[at + 3]!,
  });
  const set = (at: number, bit: number): boolean => (w[at]! & bit) !== 0;
  switch (code) {
    case ScrollOpcode.SetScrollContainer:
      return {
        type: 'container',
        id,
        axes: set(o + 1, 1)
          ? (set(o + 1, 2) ? 'xy' : 'x')
          : (set(o + 1, 2) ? 'y' : ''),
        data: w.subarray(o + 2, end),
      };
    case ScrollOpcode.ScrollCommand:
      return { type: 'command', command: w.subarray(o, end) };
    case ScrollOpcode.SetSticky: {
      const inset = (
        side: number,
      ): number | null => (set(o + 1, 1 << side) ? f[o + 2 + side]! : null);
      return {
        type: 'sticky',
        id,
        box: {
          insets: {
            top: inset(0),
            right: inset(1),
            bottom: inset(2),
            left: inset(3),
          },
          box: rect(o + 6),
          containing: rect(o + 10),
        },
      };
    }
    case ScrollOpcode.ClearSticky:
      return { type: 'sticky', id, box: undefined };
    default:
      throw new Error(`opcode ${String(code)} is no scroll op`);
  }
}
