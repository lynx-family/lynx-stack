// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The ops of a flush as text, one line an op, for the tests to compare.

import {
  LAYOUT_CONTAINED,
  LAYOUT_FIXED,
  LAYOUT_SCROLL_EXTENT,
  NONE,
  type TextCursor,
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
import type { ScrollOp } from '../../ts/scroll/ops.ts';
import type { StickyRect } from '../../ts/scroll/sticky.ts';
import { kindNames } from './encoder.ts';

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
export function dump(buffer: ArrayBuffer): string[] {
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
