// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The TypeScript reader against the Rust writer's fixture, the skip rule, and
// every malformed-buffer case.

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { expect, test } from '@rstest/core';

import {
  LAYOUT_CONTAINED,
  LAYOUT_FIXED,
  LAYOUT_SCROLL_EXTENT,
  NONE,
  Opcode,
  type TextCursor,
  UiOpDecodeError,
  type UiOpDecodeReason,
  UiOpFlush,
  type UiOpVisitor,
} from '../../ts/ops.ts';
import type {
  ExportedEffect,
  ExportedTimeline,
} from '../../ts/runtime/exported-animations.ts';
import { AXES, type Size, type Vector } from '../../ts/scroll/machine/area.ts';
import type {
  ScrollCommand,
  ScrollContainer,
} from '../../ts/scroll/machine/data.ts';
import { readCommand, readContainer } from '../../ts/scroll/machine/wire.ts';
import { ScrollOpcode, type ScrollOp } from '../../ts/scroll/ops.ts';
import type { StickyRect } from '../../ts/scroll/sticky.ts';
import { Encoder, kindNames } from '../../scripts/encoder.ts';

const data = path.resolve(import.meta.dirname, '../data');

function quote(text: string): string {
  return JSON.stringify(text);
}

function id(value: number | null): string {
  return value === null ? 'none' : String(value);
}

function orNone(text: string | null): string {
  return text === null ? 'none' : quote(text);
}

/** A node where `NONE` stands for the view. */
function orView(value: number): string {
  return value === NONE ? 'view' : String(value);
}

function timelineText(timeline: ExportedTimeline): string {
  switch (timeline.type) {
    case 'running':
      return `running from=${String(timeline.startTime)}`;
    case 'held':
      return `held at=${String(timeline.localTime)}`;
    case 'scroll':
      return `scroll ${String(timeline.source)} ${timeline.axis} ${
        timeline.range.map(quote).join('..')
      }`;
    case 'view':
      return `view ${String(timeline.subject)} ${timeline.axis} inset=${
        timeline.inset.join(',')
      } ${timeline.range.map(quote).join('..')}`;
  }
}

function effectText({ timeline, timing, tracks }: ExportedEffect): string {
  const { duration, delay, iterations, direction, fill, easing } = timing;
  const head = `${timelineText(timeline)} duration=${String(duration)} delay=${
    String(delay)
  } iterations=${
    iterations === Infinity ? 'inf' : String(iterations)
  } ${direction} ${fill} ${quote(easing)}`;
  const frames = tracks.map(({ property, keyframes }) =>
    [
      property,
      ...keyframes.map((frame) =>
        `[${String(frame.offset)} ${quote(frame.easing)} ${quote(frame.value)}]`
      ),
    ].join(' ')
  );
  return [head, ...frames].join(' ');
}

const CAPTURES = {
  auto: 'Auto',
  nearest: 'Nearest',
  'nearest-forward': 'NearestForward',
  'nearest-backward': 'NearestBackward',
} as const;

function pair({ x, y }: Vector): string {
  return `${String(x)},${String(y)}`;
}

/** The data of a container as `src/ops/scroll.rs` prints it. */
function containerText({ data, offset }: ScrollContainer): string {
  const { area } = data;
  const size = ({ width, height }: Size): string =>
    `${String(width)},${String(height)}`;
  const parts = [
    `at=${pair(offset)}`,
    `port=${size(area.scrollport)}`,
    `size=${size(area.scrollSize)}`,
  ];
  const flags = {
    user: area.userScrollable,
    chains: area.chains,
    circular: area.circular,
  };
  for (const [name, axes] of Object.entries(flags)) {
    const set = AXES.filter((axis) => axes[axis]).join('');
    if (set !== '') parts.push(`${name}=${set}`);
  }
  const captures = AXES.map((axis) => CAPTURES[area.capture[axis]]);
  if (captures.some((capture) => capture !== 'Auto')) {
    parts.push(`capture=${captures.join(',')}`);
  }
  for (const axis of AXES) {
    const table = data[axis];
    if (table === undefined) continue;
    const { points, period, mandatory } = table;
    const kind = mandatory ? 'mandatory' : 'proximity';
    const every = period === undefined ? '' : `/${String(period)}`;
    const positions = points.map(({ min, max, stop }) =>
      `,${String(min)}..${String(max)}${stop ? '!' : ''}`
    );
    parts.push(`snap-${axis}=${kind}${every}${positions.join('')}`);
  }
  return parts.join(' ');
}

function commandText({ id, number, action }: ScrollCommand): string {
  const node = `${String(id)} #${String(number)}`;
  const word = (set: boolean, text: string): string => (set ? ` ${text}` : '');
  switch (action.type) {
    case 'shift':
      return `shift-scroll ${node} ${pair(action.by)}`;
    case 'place':
      return `place-scroll ${node} ${pair(action.to)}`;
    case 'glide':
      return `glide-scroll ${node} ${pair(action.to)}${
        word(action.yieldsToPointer, 'yields')
      }${word(action.keepsSpeed, 'keeps-speed')}`;
    case 'auto-scroll':
      return `auto-scroll ${node} ${action.horizontal ? 'x' : 'y'} ${
        String(action.rate)
      }${word(action.stopAtEdge, 'stop-at-edge')}`;
  }
}

function scrollLine(op: ScrollOp): string {
  const frame = ({ left, top, width, height }: StickyRect): string =>
    [left, top, width, height].join(',');
  switch (op.type) {
    case 'container': {
      const claimed = op.axes === '' ? '' : ` claimed=${op.axes}`;
      return `set-scroll-container ${String(op.id)}${claimed} ${
        containerText(readContainer(op.id, op.data))
      }`;
    }
    case 'command':
      return commandText(readCommand(op.command));
    case 'sticky': {
      const node = String(op.id);
      if (op.box === undefined) return `clear-sticky ${node}`;
      const insets = Object.entries(op.box.insets).filter(([, inset]) =>
        inset !== null
      );
      return `set-sticky ${node}${
        insets.map(([side, inset]) => ` ${side}=${String(inset)}`).join('')
      } box=${frame(op.box.box)} in=${frame(op.box.containing)}`;
    }
  }
}

/** The lines `dump` in `src/ops/dump.rs` writes, for buffers whose floats print alike in both languages. */
function dump(buffer: ArrayBuffer): string[] {
  const flush = new UiOpFlush(buffer);
  const out = [`flush ${String(flush.sequence)}`];
  const visitor: UiOpVisitor = {
    create: (i, kind) => out.push(`create ${String(i)} ${kindNames[kind]}`),
    insert: (p, c, b) =>
      out.push(`insert ${orView(p)} ${String(c)} before=${id(b)}`),
    remove: (p, c) => out.push(`remove ${orView(p)} ${String(c)}`),
    destroy: (i) => out.push(`destroy ${String(i)}`),
    setAttribute: (i, n, v) =>
      out.push(`set-attribute ${String(i)} ${quote(n)} ${quote(v)}`),
    removeAttribute: (i, n) =>
      out.push(`remove-attribute ${String(i)} ${quote(n)}`),
    setStyle: (i, n, v) =>
      out.push(`set-style ${String(i)} ${quote(n)} ${quote(v)}`),
    removeStyle: (i, n) => out.push(`remove-style ${String(i)} ${quote(n)}`),
    setLayout: (i, x, y, w, h, pt, pr, pb, pl, bt, br, bb, bl, flags, sw, sh) =>
      out.push(
        `set-layout ${String(i)} x=${String(x)} y=${String(y)} w=${
          String(w)
        } h=${String(h)} `
          + `padding=${[pt, pr, pb, pl].join(',')} border=${
            [bt, br, bb, bl].join(',')
          }`
          + ((flags & LAYOUT_FIXED) !== 0 ? ' fixed' : '')
          + ((flags & LAYOUT_CONTAINED) !== 0 ? ' contained' : '')
          + ((flags & LAYOUT_SCROLL_EXTENT) !== 0
            ? ` extent=${String(sw)},${String(sh)}`
            : ''),
      ),
    setText: (i, text: TextCursor) => {
      let line = `set-text ${String(i)}`;
      while (text.nextLine()) {
        line += ` | baseline=${String(text.baseline)}`;
        if (!Number.isNaN(text.height)) {
          line += ` height=${String(text.height)}`;
        }
        while (text.nextRun()) {
          line += ` [x=${String(text.x)} w=${String(text.width)} ${
            quote(text.text)
          } style=${quote(text.style)}`;
          line += Number.isNaN(text.contentHeight)
            ? ']'
            : ` content=${String(text.contentHeight)} in=${id(text.inline)}]`;
        }
      }
      out.push(line);
    },
    setLooseText: (i, text, ends) => {
      let line = `set-loose-text ${String(i)} ${quote(text)}`;
      for (let end = 0; end < ends.length; end += 3) {
        line += ` [at=${String(ends[end])} held=${
          String(ends[end + 1])
        } breaks=${String(ends[end + 2] !== 0)}]`;
      }
      out.push(line);
    },
    enableEvent: (i, n) => out.push(`enable-event ${orView(i)} ${quote(n)}`),
    disableEvent: (i, n) => out.push(`disable-event ${orView(i)} ${quote(n)}`),
    setRoot: (i) => out.push(`set-root ${String(i)}`),
    finish: (flags) => out.push(`finish ${String(flags)}`),
    scroll: (op) => out.push(scrollLine(op)),
    setAnimations: (i, effects) =>
      out.push(
        [`set-animations ${String(i)}`, ...effects.map(effectText)].join(' | '),
      ),
    loadPicture: (s, request) =>
      out.push(
        `load-picture ${quote(s)} markup=${
          orNone(request.markup)
        } crossorigin=${orNone(request.crossorigin)} referrerpolicy=${
          orNone(request.referrerpolicy)
        }`,
      ),
    forgetPicture: (s) => out.push(`forget-picture ${quote(s)}`),
    setPicture: (i, s) => out.push(`set-picture ${String(i)} ${orNone(s)}`),
    setParameter: (i, n, v) =>
      out.push(`set-parameter ${String(i)} ${quote(n)} ${orNone(v)}`),
    setInline: (i, p) => out.push(`set-inline ${String(i)} ${String(p)}`),
    setFieldValue: (i, value, start, end, version, seen) =>
      out.push(
        `set-field-value ${String(i)} ${quote(value)} ${String(start)}..${
          String(end)
        } version=${String(version)} seen=${String(seen)}`,
      ),
    setFieldSelection: (i, start, end, version, seen) =>
      out.push(
        `set-field-selection ${String(i)} ${String(start)}..${
          String(end)
        } version=${String(version)} seen=${String(seen)}`,
      ),
    setFieldFocus: (i, focused) =>
      out.push(`set-field-focus ${String(i)} ${String(focused)}`),
  };
  flush.visit(visitor);
  return out;
}

function fixture(): ArrayBuffer {
  const bytes = readFileSync(path.join(data, 'ops-v5.bin'));
  return bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  );
}

test('the Rust writer fixture decodes to the op list the Rust reader dumps', () => {
  const expected = readFileSync(path.join(data, 'ops-v5.txt'), 'utf8').trimEnd()
    .split('\n');
  expect(dump(fixture())).toStrictEqual(expected);
  expect(expected.length).toBe(53);
  expect(expected[14]).toBe(
    'set-layout 1 x=10.5 y=-4 w=200 h=120.25 padding=1,2,3,4 border=5,6,7,8',
  );
  expect(expected[15]).toBe(
    'set-layout 2 x=10.5 y=-4 w=200 h=120.25 padding=1,2,3,4 border=5,6,7,8 fixed extent=300,960.5',
  );
  expect(expected[21]).toBe('insert view 4 before=none');
  expect(expected[46]).toBe(
    'set-layout 1 x=10.5 y=-4 w=200 h=120.25 padding=1,2,3,4 border=5,6,7,8 contained',
  );
  expect(expected[48]).toBe(
    'set-loose-text 2 "Hello wörld\\n" [at=5 held=1 breaks=true] [at=11 held=0 breaks=false]',
  );
  expect(expected[52]).toBe('finish 1');
});

test('strings are decoded once per flush', () => {
  const flush = new UiOpFlush(fixture());
  expect(flush.string(0)).toBe('id');
  expect(flush.string(0)).toBe(flush.string(0));
  expect(flush.stringCount).toBe(33);
});

test('the TypeScript encoder agrees with the reader', () => {
  const encoder = new Encoder();
  const buffer = encoder
    .create(3, 'box')
    .setText(3, [{
      baseline: 12,
      runs: [{ x: 1, width: 2, text: 'ab', style: '' }],
    }])
    .setText(4, [{
      baseline: 12,
      height: 15.5,
      runs: [{ x: 1, width: 2, text: 'ab', style: '' }],
    }])
    .setText(4, [
      {
        baseline: 12,
        height: 15.5,
        runs: [{
          x: 1,
          width: 2,
          text: 'ab',
          style: '',
          contentHeight: 14,
          inline: 9,
        }],
      },
      {
        baseline: 30,
        height: 16,
        runs: [{ x: 1, width: 2, text: 'ab', style: '', contentHeight: 13.5 }],
      },
    ])
    .setLooseText(4, 'a b\n', [[1, 1, true], [3, 0, false]])
    .setInline(4, 3)
    .setFieldValue(5, 'ab', 1, 2, 3, 4)
    .setFieldSelection(5, 1, 2, 3, 4)
    .setFieldFocus(5, false)
    .finish(true);
  expect(dump(buffer)).toStrictEqual([
    'flush 0',
    'create 3 box',
    'set-text 3 | baseline=12 [x=1 w=2 "ab" style=""]',
    'set-text 4 | baseline=12 height=15.5 [x=1 w=2 "ab" style=""]',
    'set-text 4 | baseline=12 height=15.5 [x=1 w=2 "ab" style="" content=14 in=9] | baseline=30 height=16 [x=1 w=2 "ab" style="" content=13.5 in=none]',
    'set-loose-text 4 "a b\\n" [at=1 held=1 breaks=true] [at=3 held=0 breaks=false]',
    'set-inline 4 3',
    'set-field-value 5 "ab" 1..2 version=3 seen=4',
    'set-field-selection 5 1..2 version=3 seen=4',
    'set-field-focus 5 false',
    'finish 1',
  ]);
  expect(new UiOpFlush(encoder.finish()).sequence).toBe(1);
});

test('a set of animations is read whole or refused', () => {
  expect(dump(new Encoder().raw(28, [1, 0]).finish())).toStrictEqual([
    'flush 0',
    'set-animations 1',
    'finish 0',
  ]);
  for (const operands of [[1, 1], [1, 1, 9], [1, 1, 0, 0, 0]]) {
    rejects(new Encoder().raw(28, operands).finish(), 'malformed-op');
  }
});

test('unknown opcodes are skipped and trailing operands ignored', () => {
  const buffer = new Encoder().raw(200, [1, 2, 3]).raw(4, [9, 99]).finish();
  expect(dump(buffer)).toStrictEqual(['flush 0', 'destroy 9', 'finish 0']);
});

function rejects(buffer: ArrayBuffer, reason: UiOpDecodeReason): void {
  let thrown: unknown;
  try {
    dump(buffer);
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(UiOpDecodeError);
  expect((thrown as UiOpDecodeError).reason).toBe(reason);
}

function edited(
  edit: (words: Uint32Array, bytes: Uint8Array) => void,
  extra = 0,
): ArrayBuffer {
  const source = new Encoder().create(1, 'box').setAttribute(1, 'id', 'a')
    .finish();
  const buffer = new ArrayBuffer(source.byteLength + extra);
  new Uint8Array(buffer).set(new Uint8Array(source));
  edit(
    new Uint32Array(buffer, 0, Math.floor(buffer.byteLength / 4)),
    new Uint8Array(buffer),
  );
  return buffer;
}

test('malformed buffers throw UiOpDecodeError', () => {
  const good = edited(() => undefined);
  rejects(good.slice(0, 20), 'truncated-header');
  rejects(edited((w) => (w[0] = 0)), 'bad-magic');
  rejects(edited((w) => (w[1] = 1)), 'bad-version');
  rejects(edited((w) => (w[3] = 1000)), 'truncated-ops');
  rejects(edited((w) => (w[4] = 1000)), 'truncated-string-index');
  rejects(edited((w) => (w[5] = 1000)), 'truncated-utf8');
  rejects(edited(() => undefined, 4), 'trailing-bytes');
  rejects(edited(() => undefined, 1), 'trailing-bytes');
  const index = 6 + 3 + 4 + 2;
  rejects(edited((w) => (w[index + 1] = 5)), 'string-bounds');
  rejects(edited((_, b) => (b[(index + 4) * 4] = 0xff)), 'invalid-utf8');
  rejects(edited((w) => (w[11] = 7)), 'string-out-of-range');
  rejects(edited((w) => (w[8] = 10)), 'malformed-op');
  rejects(edited((w) => (w[6] = 1 | (1 << 8))), 'malformed-op');
  rejects(edited((w) => (w[6] = 1 | (40 << 8))), 'truncated-op');
  const text = new Encoder()
    .setText(1, [{
      baseline: 1,
      runs: [{ x: 0, width: 1, text: 'a', style: '' }],
    }])
    .finish();
  new Uint32Array(text)[8] = 2;
  rejects(text, 'malformed-op');
  const loose = (words: number, at: number): ArrayBuffer => {
    const buffer = new Encoder().setLooseText(1, 'a').finish();
    new Uint32Array(buffer)[at] = words;
    return buffer;
  };
  rejects(loose(Opcode.SetLooseText | (1 << 8), 6), 'malformed-op');
  rejects(loose(1, 9), 'malformed-op');
  rejects(loose(7, 8), 'string-out-of-range');
  for (
    const [code, least] of [
      [ScrollOpcode.SetScrollContainer, 9],
      [ScrollOpcode.ScrollCommand, 6],
    ] as const
  ) {
    const short = Array.from({ length: least - 1 }, () => 0);
    rejects(new Encoder().raw(code, short).finish(), 'malformed-op');
  }
});
