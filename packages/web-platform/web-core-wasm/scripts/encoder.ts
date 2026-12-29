// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// A test-only UI-op writer in TypeScript, for building flushes in Node that
// the applier check sends to Chrome and the reader tests corrupt. The
// product's writer is the engine's Rust `OpWriter`; the byte agreement
// between the two formats is pinned by `tests/data/ops-v5.bin`, which the
// Rust writer produces and `tests/runtime/ops.test.ts` decodes. This file is not part of
// the package's `dist`.

import {
  FINISH_FIRST_SCREEN,
  HEADER_WORDS,
  Kind,
  MAGIC,
  NONE,
  Opcode,
  VERSION,
} from '../ts/ops.ts';
import { ScrollOpcode } from '../ts/scroll/ops.ts';

/** The kinds by the names `src/ops/dump.rs` prints, in the order of their numbers. */
export const kindNames = [
  'box',
  'text',
  'inline',
  'picture',
  'line-control',
  'area-control',
  'video',
  'frame',
  'web-view',
  'audio',
] as const satisfies { length: 10 };

export type KindName = (typeof kindNames)[number];

const kinds: Readonly<Record<KindName, Kind>> = {
  'box': Kind.Box,
  'text': Kind.Text,
  'inline': Kind.Inline,
  'picture': Kind.Picture,
  'line-control': Kind.LineControl,
  'area-control': Kind.AreaControl,
  'video': Kind.Video,
  'frame': Kind.Frame,
  'web-view': Kind.WebView,
  'audio': Kind.Audio,
};

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
  padding?: [number, number, number, number];
  border?: [number, number, number, number];
}

export interface Run {
  x: number;
  width: number;
  text: string;
  style: string;
  /** The run's ascent plus descent; written only when every line has a height and every run this. */
  contentHeight?: number;
  /** The innermost inline element the run is in; written with `contentHeight`. */
  inline?: number;
}

export interface Line {
  baseline: number;
  /** The line's height; written only when every line of the record has one. */
  height?: number;
  runs: Run[];
}

const bits = new Float32Array(1);
const bitsWords = new Uint32Array(bits.buffer);
export function f32(value: number): number {
  bits[0] = value;
  return bitsWords[0]!;
}

/**
 * The words of a scroll container without snap tables, in the order of
 * `ts/scroll/machine/wire.ts`: of `flags`, 1 and 2 are the axes
 * the user scrolls and 4 and 8 those that chain.
 */
export function scrollContainerWords(
  offset: [number, number],
  port: [number, number],
  size: [number, number],
  flags: number,
): number[] {
  return [...[...offset, ...port, ...size].map(f32), flags];
}

export class Encoder {
  sequence = 0;
  #ops: number[] = [];
  #strings = new Map<string, number>();

  #str(text: string): number {
    let index = this.#strings.get(text);
    if (index === undefined) {
      index = this.#strings.size;
      this.#strings.set(text, index);
    }
    return index;
  }

  #optional(text: string | null): number {
    return text === null ? NONE : this.#str(text);
  }

  raw(code: number, operands: number[]): this {
    this.#ops.push(code | (operands.length << 8), ...operands);
    return this;
  }

  /** `axes`, the claimed ones: 1 for x and 2 for y. `words`: `scrollContainerWords`. */
  setScrollContainer(id: number, axes: number, words: number[]): this {
    return this.raw(ScrollOpcode.SetScrollContainer, [id, axes, ...words]);
  }

  create(id: number, kind: KindName): this {
    return this.raw(Opcode.Create, [id, kinds[kind]]);
  }

  insert(parent: number, child: number, before: number | null = null): this {
    return this.raw(Opcode.Insert, [parent, child, before ?? NONE]);
  }

  remove(parent: number, child: number): this {
    return this.raw(Opcode.Remove, [parent, child]);
  }

  destroy(id: number): this {
    return this.raw(Opcode.Destroy, [id]);
  }

  setAttribute(id: number, name: string, value: string): this {
    return this.raw(Opcode.SetAttribute, [
      id,
      this.#str(name),
      this.#str(value),
    ]);
  }

  setStyle(id: number, property: string, value: string): this {
    return this.raw(Opcode.SetStyle, [
      id,
      this.#str(property),
      this.#str(value),
    ]);
  }

  removeStyle(id: number, property: string): this {
    return this.raw(Opcode.RemoveStyle, [id, this.#str(property)]);
  }

  setLayout(id: number, box: Box, flags = 0, extent?: [number, number]): this {
    const p = box.padding ?? [0, 0, 0, 0];
    const b = box.border ?? [0, 0, 0, 0];
    const operands = [
      id,
      ...[box.x, box.y, box.width, box.height, ...p, ...b].map(f32),
    ];
    if (flags !== 0) operands.push(flags);
    if (extent !== undefined) operands.push(...extent.map(f32));
    return this.raw(Opcode.SetLayout, operands);
  }

  /** `ends`: where a line end is in `text`, how much of it it holds, and whether it breaks. */
  setLooseText(
    id: number,
    text: string,
    ends: [at: number, held: number, breaks: boolean][] = [],
  ): this {
    return this.raw(Opcode.SetLooseText, [
      id,
      this.#str(text),
      ends.length,
      ...ends.flat().map(Number),
    ]);
  }

  setText(id: number, lines: Line[]): this {
    const operands = [id, lines.length];
    for (const line of lines) {
      operands.push(f32(line.baseline), line.runs.length);
      for (const run of line.runs) {
        operands.push(
          f32(run.x),
          f32(run.width),
          this.#str(run.text),
          this.#str(run.style),
        );
      }
    }
    const heights = lines.map((line) => line.height);
    if (heights.every((height) => height !== undefined)) {
      operands.push(...heights.map(f32));
      const runs = lines.flatMap((line) => line.runs);
      if (runs.every((run) => run.contentHeight !== undefined)) {
        for (const run of runs) {
          operands.push(f32(run.contentHeight!), run.inline ?? NONE);
        }
      }
    }
    return this.raw(Opcode.SetText, operands);
  }

  loadPicture(
    source: string,
    markup: string | null = null,
    crossorigin: string | null = null,
    referrerpolicy: string | null = null,
  ): this {
    return this.raw(Opcode.LoadPicture, [
      this.#str(source),
      ...[markup, crossorigin, referrerpolicy].map((text) =>
        this.#optional(text)
      ),
    ]);
  }

  forgetPicture(source: string): this {
    return this.raw(Opcode.ForgetPicture, [this.#str(source)]);
  }

  setPicture(id: number, source: string | null): this {
    return this.raw(Opcode.SetPicture, [id, this.#optional(source)]);
  }

  setParameter(id: number, name: string, value: string | null): this {
    return this.raw(Opcode.SetParameter, [
      id,
      this.#str(name),
      this.#optional(value),
    ]);
  }

  enableEvent(id: number, name: string): this {
    return this.raw(Opcode.EnableEvent, [id, this.#str(name)]);
  }

  disableEvent(id: number, name: string): this {
    return this.raw(Opcode.DisableEvent, [id, this.#str(name)]);
  }

  setInline(id: number, parent: number): this {
    return this.raw(Opcode.SetInline, [id, parent]);
  }

  setFieldValue(
    id: number,
    value: string,
    start: number,
    end: number,
    version: number,
    seen: number,
  ): this {
    return this.raw(Opcode.SetFieldValue, [
      id,
      version,
      seen,
      start,
      end,
      this.#str(value),
    ]);
  }

  setFieldSelection(
    id: number,
    start: number,
    end: number,
    version: number,
    seen: number,
  ): this {
    return this.raw(Opcode.SetFieldSelection, [id, version, seen, start, end]);
  }

  setFieldFocus(id: number, focused: boolean): this {
    return this.raw(Opcode.SetFieldFocus, [id, focused ? 1 : 0]);
  }

  setRoot(id: number): this {
    return this.raw(Opcode.SetRoot, [id]);
  }

  /** Appends Finish, returns the flush and starts the next one. */
  finish(firstScreen = false): ArrayBuffer {
    this.raw(Opcode.Finish, [firstScreen ? FINISH_FIRST_SCREEN : 0]);
    const utf8 = new TextEncoder();
    const encoded = [...this.#strings.keys()].map((text) => utf8.encode(text));
    const stringBytes = encoded.reduce((sum, bytes) => sum + bytes.length, 0);
    const words = HEADER_WORDS + this.#ops.length + encoded.length * 2;
    const buffer = new ArrayBuffer(words * 4 + Math.ceil(stringBytes / 4) * 4);
    const view = new Uint32Array(buffer, 0, words);
    view.set([
      MAGIC,
      VERSION,
      this.sequence,
      this.#ops.length,
      encoded.length,
      stringBytes,
    ]);
    view.set(this.#ops, HEADER_WORDS);
    const bytes = new Uint8Array(buffer, words * 4);
    let offset = 0;
    encoded.forEach((text, index) => {
      view[HEADER_WORDS + this.#ops.length + index * 2] = offset;
      view[HEADER_WORDS + this.#ops.length + index * 2 + 1] = text.length;
      bytes.set(text, offset);
      offset += text.length;
    });
    this.#ops = [];
    this.#strings.clear();
    this.sequence = (this.sequence + 1) >>> 0;
    return buffer;
  }
}
