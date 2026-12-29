// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The main-thread reader of a UI-op flush (`docs/ui-ops.md`), the format the
// engine's `OpWriter` (`src/ops/writer.rs`) produces.
//
// A flush is read through one `Uint32Array` and one `Float32Array` over the
// buffer, so an op costs word reads and a visitor call and
// allocates nothing. Strings are decoded on first use and cached for the rest
// of the flush: a tag or property name that hundreds of ops share is decoded
// once, and a string no op reads is never decoded. The text of a `SetText` is
// handed to the visitor as a reused cursor rather than as arrays, for the same
// reason.
//
// Typed arrays read in the platform's byte order and the format is
// little-endian; every browser this package targets is little-endian, and the
// module refuses to load on a big-endian one rather than misread.
//
// What is checked: the header, every section length, the string index
// bounds, UTF-8 (when a string is decoded), each record's operand count, and
// every string number an op names. Unknown opcodes are skipped by their
// operand count, and a known op ignores operand words beyond those it reads,
// as the format's forward-compatibility rule says.

import { readAnimations } from './animation-op.ts';
import type { ExportedEffect } from './runtime/exported-animations.ts';
import { readScrollOp, SCROLL_OPERANDS, type ScrollOp } from './scroll/ops.ts';

export const MAGIC = 0x504f554c;
export const VERSION = 5;
export const HEADER_WORDS = 6;
/**
 * No node; as the parent of an `Insert` or a `Remove` the layer above the
 * page, and as the node of an `EnableEvent` or a `DisableEvent` the view.
 */
export const NONE = 0xffffffff;
export const FINISH_FIRST_SCREEN = 1;
/** `SetLayout` flags bit 0: the node is `position: fixed`, its rectangle against its fixed containing block. */
export const LAYOUT_FIXED = 1;
/** `SetLayout` flags bit 1: two more words follow, the node's scrollable width and height. */
export const LAYOUT_SCROLL_EXTENT = 2;
/** `SetLayout` flags bit 2: the node has children and nothing below it is fixed or has a `z-index`, so `contain: size layout` changes no picture. */
export const LAYOUT_CONTAINED = 4;

export const Opcode = {
  Create: 1,
  Insert: 2,
  Remove: 3,
  Destroy: 4,
  SetAttribute: 5,
  RemoveAttribute: 6,
  SetStyle: 7,
  RemoveStyle: 8,
  SetLayout: 9,
  SetText: 10,
  EnableEvent: 11,
  DisableEvent: 12,
  SetRoot: 13,
  Finish: 14,
  SetInline: 15,
  LoadPicture: 21,
  ForgetPicture: 22,
  SetPicture: 23,
  SetParameter: 24,
  SetFieldValue: 25,
  SetFieldSelection: 26,
  SetFieldFocus: 27,
  SetAnimations: 28,
  SetLooseText: 29,
} as const;

export type Opcode = (typeof Opcode)[keyof typeof Opcode];

/** The element a `Create` asks for, by what its box holds. */
export const Kind = {
  Box: 0,
  Text: 1,
  Inline: 2,
  Picture: 3,
  LineControl: 4,
  AreaControl: 5,
  Video: 6,
  Frame: 7,
  WebView: 8,
  Audio: 9,
} as const;

export type Kind = (typeof Kind)[keyof typeof Kind];

const KINDS = 10;

/** The operand words every op has at least, by opcode; none for an opcode this reader does not know. */
const OPERANDS: Readonly<Partial<Record<number, number>>> = {
  [Opcode.Create]: 2,
  [Opcode.Insert]: 3,
  [Opcode.Remove]: 2,
  [Opcode.Destroy]: 1,
  [Opcode.SetAttribute]: 3,
  [Opcode.RemoveAttribute]: 2,
  [Opcode.SetStyle]: 3,
  [Opcode.RemoveStyle]: 2,
  [Opcode.SetLayout]: 13,
  [Opcode.SetText]: 2,
  [Opcode.EnableEvent]: 2,
  [Opcode.DisableEvent]: 2,
  [Opcode.SetRoot]: 1,
  [Opcode.Finish]: 1,
  [Opcode.SetInline]: 2,
  ...SCROLL_OPERANDS,
  [Opcode.LoadPicture]: 4,
  [Opcode.ForgetPicture]: 1,
  [Opcode.SetPicture]: 2,
  [Opcode.SetParameter]: 3,
  [Opcode.SetFieldValue]: 6,
  [Opcode.SetFieldSelection]: 5,
  [Opcode.SetFieldFocus]: 2,
  [Opcode.SetAnimations]: 2,
  [Opcode.SetLooseText]: 3,
};

if (new Uint8Array(new Uint32Array([1]).buffer)[0] !== 1) {
  throw new Error('web-core-wasm reads UI ops on little-endian platforms only');
}

export type UiOpDecodeReason =
  | 'bad-magic'
  | 'bad-version'
  | 'truncated-header'
  | 'truncated-ops'
  | 'truncated-string-index'
  | 'truncated-utf8'
  | 'trailing-bytes'
  | 'string-bounds'
  | 'invalid-utf8'
  | 'truncated-op'
  | 'malformed-op'
  | 'string-out-of-range';

/** A buffer that does not follow the UI-op format. */
export class UiOpDecodeError extends Error {
  override readonly name = 'UiOpDecodeError';
  readonly reason: UiOpDecodeReason;
  /** The word offset in the op section of the op at fault, or -1. */
  readonly offset: number;

  constructor(reason: UiOpDecodeReason, message: string, offset = -1) {
    super(message);
    this.reason = reason;
    this.offset = offset;
  }
}

/**
 * The lines and runs of one `SetText`, walked in order: `nextLine()` moves to
 * the next line and reads its `baseline` and `height`, `nextRun()` moves to
 * the next run of that line and reads its fields. The object is reused for
 * every `SetText` of a flush and is valid only during the visitor call it is passed to.
 */
export interface TextCursor {
  readonly lineCount: number;
  readonly baseline: number;
  /** The height of the line's box, `NaN` in a record written without line heights. */
  readonly height: number;
  readonly runCount: number;
  readonly x: number;
  readonly width: number;
  readonly text: string;
  readonly style: string;
  /** The height of the run's face, ascent and descent; `NaN` in a record written without content heights. */
  readonly contentHeight: number;
  /** The innermost inline element (`SetInline`) the run is in, or `null`. */
  readonly inline: number | null;
  nextLine(): boolean;
  nextRun(): boolean;
}

/** How a picture is loaded: from the SVG text its name stands for, or by its URL. */
export interface PictureRequest {
  readonly markup: string | null;
  readonly crossorigin: string | null;
  readonly referrerpolicy: string | null;
}

/**
 * One method per opcode. `before` is `null` where the format
 * says none, except that an operand whose `NONE` stands for the view
 * (`Insert`, `Remove`, `EnableEvent`, `DisableEvent`) is passed as it is.
 * Layout values are CSS pixels.
 */
export interface UiOpVisitor {
  create(id: number, kind: Kind): void;
  insert(parent: number, child: number, before: number | null): void;
  remove(parent: number, child: number): void;
  destroy(id: number): void;
  setAttribute(id: number, name: string, value: string): void;
  removeAttribute(id: number, name: string): void;
  setStyle(id: number, property: string, value: string): void;
  removeStyle(id: number, property: string): void;
  setLayout(
    id: number,
    x: number,
    y: number,
    width: number,
    height: number,
    paddingTop: number,
    paddingRight: number,
    paddingBottom: number,
    paddingLeft: number,
    borderTop: number,
    borderRight: number,
    borderBottom: number,
    borderLeft: number,
    flags: number,
    scrollWidth: number,
    scrollHeight: number,
  ): void;
  setText(id: number, text: TextCursor): void;
  /** `ends` has three words a line end: where it is in `text`, how much of it it holds, and whether it breaks. */
  setLooseText(id: number, text: string, ends: Uint32Array): void;
  enableEvent(id: number, name: string): void;
  disableEvent(id: number, name: string): void;
  setRoot(id: number): void;
  finish(flags: number): void;
  setInline(id: number, parent: number): void;
  /** An op of the scroll containers (`ts/scroll/ops.ts`). */
  scroll(op: ScrollOp): void;
  setAnimations(id: number, effects: ExportedEffect[]): void;
  loadPicture(source: string, request: PictureRequest): void;
  forgetPicture(source: string): void;
  setPicture(id: number, source: string | null): void;
  setParameter(id: number, name: string, value: string | null): void;
  /** `version` and `seen` are what the value was computed from (`docs/text-field.md`). */
  setFieldValue(
    id: number,
    value: string,
    start: number,
    end: number,
    version: number,
    seen: number,
  ): void;
  setFieldSelection(
    id: number,
    start: number,
    end: number,
    version: number,
    seen: number,
  ): void;
  setFieldFocus(id: number, focused: boolean): void;
}

const decoder = new TextDecoder('utf-8', { fatal: true });

class Cursor implements TextCursor {
  lineCount = 0;
  baseline = 0;
  height = Number.NaN;
  runCount = 0;
  x = 0;
  width = 0;
  text = '';
  style = '';
  contentHeight = Number.NaN;
  inline: number | null = null;
  #flush: UiOpFlush;
  #at = 0;
  #heights = -1;
  #contents = -1;
  #linesLeft = 0;
  #runsLeft = 0;

  constructor(flush: UiOpFlush) {
    this.#flush = flush;
  }

  reset(at: number, lines: number, heights: number, contents: number): void {
    this.#at = at;
    this.#contents = contents;
    this.contentHeight = Number.NaN;
    this.inline = null;
    this.#heights = heights;
    this.lineCount = lines;
    this.#linesLeft = lines;
    this.#runsLeft = 0;
  }

  nextLine(): boolean {
    this.#at += this.#runsLeft * 5;
    if (this.#contents >= 0) this.#contents += this.#runsLeft * 2;
    this.#runsLeft = 0;
    if (this.#linesLeft === 0) return false;
    this.#linesLeft -= 1;
    const f = this.#flush.floats;
    const w = this.#flush.words;
    this.baseline = f[this.#at]!;
    this.height = this.#heights < 0
      ? Number.NaN
      : f[this.#heights + this.lineCount - this.#linesLeft - 1]!;
    this.runCount = w[this.#at + 1]!;
    this.#runsLeft = this.runCount;
    this.#at += 2;
    return true;
  }

  nextRun(): boolean {
    if (this.#runsLeft === 0) return false;
    this.#runsLeft -= 1;
    const w = this.#flush.words;
    const at = this.#at;
    this.x = this.#flush.floats[at]!;
    this.width = this.#flush.floats[at + 1]!;
    this.text = this.#flush.string(w[at + 2]!);
    this.style = this.#flush.string(w[at + 3]!);
    if (this.#contents >= 0) {
      this.contentHeight = this.#flush.floats[this.#contents]!;
      const inline = w[this.#contents + 1]!;
      this.inline = inline === NONE ? null : inline;
      this.#contents += 2;
    }
    this.#at += 4;
    return true;
  }
}

/** One received flush: its header checked, its ops ready to walk. */
export class UiOpFlush {
  readonly sequence: number;
  /** The whole buffer as words; op operands are read from here. */
  readonly words: Uint32Array;
  readonly floats: Float32Array;
  readonly #bytes: Uint8Array;
  readonly #opsEnd: number;
  readonly #indexStart: number;
  readonly #utf8Start: number;
  readonly #strings: (string | undefined)[];

  constructor(buffer: ArrayBuffer) {
    if (buffer.byteLength < HEADER_WORDS * 4) {
      throw new UiOpDecodeError(
        'truncated-header',
        'the buffer is shorter than the header',
      );
    }
    if (buffer.byteLength % 4 !== 0) {
      throw new UiOpDecodeError(
        'trailing-bytes',
        'the buffer length is not a multiple of 4',
      );
    }
    const words = new Uint32Array(buffer);
    if (words[0] !== MAGIC) {
      throw new UiOpDecodeError(
        'bad-magic',
        `bad magic 0x${words[0]!.toString(16)}`,
      );
    }
    if (words[1] !== VERSION) {
      throw new UiOpDecodeError(
        'bad-version',
        `unsupported version ${String(words[1])}`,
      );
    }
    const total = words.length;
    const opWords = words[3]!;
    const stringCount = words[4]!;
    const stringBytes = words[5]!;
    const opsEnd = HEADER_WORDS + opWords;
    if (opsEnd > total) {
      throw new UiOpDecodeError(
        'truncated-ops',
        'the op section runs past the buffer',
      );
    }
    const indexEnd = opsEnd + stringCount * 2;
    if (indexEnd > total) {
      throw new UiOpDecodeError(
        'truncated-string-index',
        'the string index runs past the buffer',
      );
    }
    const utf8Words = Math.ceil(stringBytes / 4);
    if (indexEnd + utf8Words > total) {
      throw new UiOpDecodeError(
        'truncated-utf8',
        'the UTF-8 section runs past the buffer',
      );
    }
    if (indexEnd + utf8Words !== total) {
      throw new UiOpDecodeError(
        'trailing-bytes',
        'bytes follow the UTF-8 section',
      );
    }
    for (let i = 0; i < stringCount; i += 1) {
      const offset = words[opsEnd + i * 2]!;
      const length = words[opsEnd + i * 2 + 1]!;
      if (offset + length > stringBytes) {
        throw new UiOpDecodeError(
          'string-bounds',
          `string ${String(i)} lies outside the UTF-8 section`,
        );
      }
    }
    this.sequence = words[2]!;
    this.words = words;
    this.floats = new Float32Array(buffer);
    this.#bytes = new Uint8Array(buffer);
    this.#opsEnd = opsEnd;
    this.#indexStart = opsEnd;
    this.#utf8Start = indexEnd * 4;
    this.#strings = new Array<string | undefined>(stringCount);
  }

  get stringCount(): number {
    return this.#strings.length;
  }

  /** String `index` of this flush, decoded on first use. */
  string(index: number): string {
    const cached = this.#strings[index];
    if (cached !== undefined) return cached;
    if (index >= this.#strings.length) {
      throw new UiOpDecodeError(
        'string-out-of-range',
        `string ${String(index)} does not exist`,
      );
    }
    const offset = this.words[this.#indexStart + index * 2]!;
    const length = this.words[this.#indexStart + index * 2 + 1]!;
    const start = this.#utf8Start + offset;
    let text: string;
    try {
      text = decoder.decode(this.#bytes.subarray(start, start + length));
    } catch {
      throw new UiOpDecodeError(
        'invalid-utf8',
        `string ${String(index)} is not UTF-8`,
      );
    }
    this.#strings[index] = text;
    return text;
  }

  /** Calls `visitor` once per op, in order. Throws `UiOpDecodeError` at the first fault. */
  visit(visitor: UiOpVisitor): void {
    const w = this.words;
    const f = this.floats;
    const end = this.#opsEnd;
    const cursor = new Cursor(this);
    let at = HEADER_WORDS;
    while (at < end) {
      const head = w[at]!;
      const code = head & 0xff;
      const count = head >>> 8;
      const offset = at - HEADER_WORDS;
      const o = at + 1;
      at = o + count;
      if (at > end) {
        throw new UiOpDecodeError(
          'truncated-op',
          `op at word ${String(offset)} runs past the op section`,
          offset,
        );
      }
      const least = OPERANDS[code];
      if (least === undefined) continue;
      if (count < least) {
        throw new UiOpDecodeError(
          'malformed-op',
          `op ${String(code)} at word ${String(offset)} has too few operands`,
          offset,
        );
      }
      switch (code) {
        case Opcode.Create:
          if (w[o + 1]! >= KINDS) {
            throw new UiOpDecodeError(
              'malformed-op',
              `op ${String(code)} at word ${
                String(offset)
              } names an unknown kind`,
              offset,
            );
          }
          visitor.create(w[o]!, w[o + 1]! as Kind);
          break;
        case Opcode.Insert: {
          const before = w[o + 2]!;
          visitor.insert(w[o]!, w[o + 1]!, before === NONE ? null : before);
          break;
        }
        case Opcode.Remove:
          visitor.remove(w[o]!, w[o + 1]!);
          break;
        case Opcode.Destroy:
          visitor.destroy(w[o]!);
          break;
        case Opcode.SetAttribute:
          visitor.setAttribute(
            w[o]!,
            this.#named(w[o + 1]!, code, offset),
            this.#named(w[o + 2]!, code, offset),
          );
          break;
        case Opcode.RemoveAttribute:
          visitor.removeAttribute(w[o]!, this.#named(w[o + 1]!, code, offset));
          break;
        case Opcode.SetStyle:
          visitor.setStyle(
            w[o]!,
            this.#named(w[o + 1]!, code, offset),
            this.#named(w[o + 2]!, code, offset),
          );
          break;
        case Opcode.RemoveStyle:
          visitor.removeStyle(w[o]!, this.#named(w[o + 1]!, code, offset));
          break;
        case Opcode.SetLayout:
          visitor.setLayout(
            w[o]!,
            f[o + 1]!,
            f[o + 2]!,
            f[o + 3]!,
            f[o + 4]!,
            f[o + 5]!,
            f[o + 6]!,
            f[o + 7]!,
            f[o + 8]!,
            f[o + 9]!,
            f[o + 10]!,
            f[o + 11]!,
            f[o + 12]!,
            count > 13 ? w[o + 13]! : 0,
            count > 15 ? f[o + 14]! : 0,
            count > 15 ? f[o + 15]! : 0,
          );
          break;
        case Opcode.SetText: {
          const lines = w[o + 1]!;
          let t = o + 2;
          let total = 0;
          for (let line = 0; line < lines; line += 1) {
            if (t + 2 > at) throw this.#malformed(code, offset);
            const runs = w[t + 1]!;
            t += 2;
            total += runs;
            if (t + runs * 4 > at) throw this.#malformed(code, offset);
            for (let run = 0; run < runs; run += 1) {
              this.#check(w[t + 2]!, code, offset);
              this.#check(w[t + 3]!, code, offset);
              t += 4;
            }
          }
          cursor.reset(
            o + 2,
            lines,
            t + lines <= at ? t : -1,
            t + lines + total * 2 <= at ? t + lines : -1,
          );
          visitor.setText(w[o]!, cursor);
          break;
        }
        case Opcode.SetLooseText: {
          const end = o + 3 + w[o + 2]! * 3;
          if (end > at) throw this.#malformed(code, offset);
          visitor.setLooseText(
            w[o]!,
            this.#named(w[o + 1]!, code, offset),
            w.subarray(o + 3, end),
          );
          break;
        }
        case Opcode.EnableEvent:
          visitor.enableEvent(w[o]!, this.#named(w[o + 1]!, code, offset));
          break;
        case Opcode.DisableEvent:
          visitor.disableEvent(w[o]!, this.#named(w[o + 1]!, code, offset));
          break;
        case Opcode.SetRoot:
          visitor.setRoot(w[o]!);
          break;
        case Opcode.Finish:
          visitor.finish(w[o]!);
          break;
        case Opcode.SetInline:
          visitor.setInline(w[o]!, w[o + 1]!);
          break;
        case Opcode.LoadPicture:
          visitor.loadPicture(this.#named(w[o]!, code, offset), {
            markup: this.#optional(w[o + 1]!, code, offset),
            crossorigin: this.#optional(w[o + 2]!, code, offset),
            referrerpolicy: this.#optional(w[o + 3]!, code, offset),
          });
          break;
        case Opcode.ForgetPicture:
          visitor.forgetPicture(this.#named(w[o]!, code, offset));
          break;
        case Opcode.SetPicture:
          visitor.setPicture(w[o]!, this.#optional(w[o + 1]!, code, offset));
          break;
        case Opcode.SetParameter:
          visitor.setParameter(
            w[o]!,
            this.#named(w[o + 1]!, code, offset),
            this.#optional(w[o + 2]!, code, offset),
          );
          break;
        case Opcode.SetFieldValue:
          visitor.setFieldValue(
            w[o]!,
            this.#named(w[o + 5]!, code, offset),
            w[o + 3]!,
            w[o + 4]!,
            w[o + 1]!,
            w[o + 2]!,
          );
          break;
        case Opcode.SetFieldSelection:
          visitor.setFieldSelection(
            w[o]!,
            w[o + 3]!,
            w[o + 4]!,
            w[o + 1]!,
            w[o + 2]!,
          );
          break;
        case Opcode.SetFieldFocus:
          visitor.setFieldFocus(w[o]!, w[o + 1]! !== 0);
          break;
        case Opcode.SetAnimations: {
          const effects = readAnimations(
            w,
            o + 1,
            at,
            (index) => this.#named(index, code, offset),
          );
          if (effects === undefined) throw this.#malformed(code, offset);
          visitor.setAnimations(w[o]!, effects);
          break;
        }
        default:
          if (code in SCROLL_OPERANDS) {
            visitor.scroll(readScrollOp(code, w, f, o, at));
          }
      }
    }
  }

  #malformed(code: number, offset: number): UiOpDecodeError {
    return new UiOpDecodeError(
      'malformed-op',
      `op ${String(code)} at word ${String(offset)} has too few operands`,
      offset,
    );
  }

  #optional(index: number, code: number, offset: number): string | null {
    return index === NONE ? null : this.#named(index, code, offset);
  }

  #named(index: number, code: number, offset: number): string {
    this.#check(index, code, offset);
    return this.string(index);
  }

  #check(index: number, code: number, offset: number): void {
    if (index >= this.#strings.length) {
      throw new UiOpDecodeError(
        'string-out-of-range',
        `op ${String(code)} at word ${String(offset)} names string ${
          String(index)
        }, which does not exist`,
        offset,
      );
    }
  }
}
