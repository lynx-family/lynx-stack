// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The UI ops of the scroll containers and the sticky boxes, as
// `src/ops/scroll.rs` writes them. `ts/ops.ts` checks a record's length against
// `SCROLL_OPERANDS` and passes the op on as one object. `driver.ts` carries them
// out.

import type { CircularAxis } from './circular.ts';
import type { Offset } from './scrollers.ts';
import type { StickyBox, StickyRect } from './sticky.ts';

export const ScrollOpcode = {
  Track: 16,
  SetCircular: 17,
  SetOffset: 18,
  SetSticky: 19,
  ClearSticky: 20,
} as const;

/** The operand words of each. */
export const SCROLL_OPERANDS: Readonly<Partial<Record<number, number>>> = {
  [ScrollOpcode.Track]: 2,
  [ScrollOpcode.SetCircular]: 3,
  [ScrollOpcode.SetOffset]: 4,
  [ScrollOpcode.SetSticky]: 14,
  [ScrollOpcode.ClearSticky]: 1,
};

export type ScrollOp =
  /** `axes`: those the engine scrolls at the node or at a container above it. */
  | { type: 'track'; id: number; axes: '' | 'x' | 'y' | 'xy' }
  | { type: 'circular'; id: number; axis: CircularAxis | undefined }
  | { type: 'offset'; id: number; offset: Offset; moving: boolean }
  | { type: 'sticky'; id: number; box: StickyBox | undefined };

/** The op of opcode `code` whose operands start at word `o` of `w`, which `f` reads as floats. */
export function readScrollOp(
  code: number,
  w: Uint32Array,
  f: Float32Array,
  o: number,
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
    case ScrollOpcode.Track:
      return {
        type: 'track',
        id,
        axes: set(o + 1, 1)
          ? (set(o + 1, 2) ? 'xy' : 'x')
          : (set(o + 1, 2) ? 'y' : ''),
      };
    case ScrollOpcode.SetCircular:
      return {
        type: 'circular',
        id,
        axis: f[o + 2]! > 0
          ? { horizontal: set(o + 1, 1), period: f[o + 2]! }
          : undefined,
      };
    case ScrollOpcode.SetOffset:
      return {
        type: 'offset',
        id,
        offset: { left: f[o + 1]!, top: f[o + 2]! },
        moving: set(o + 3, 1),
      };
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
