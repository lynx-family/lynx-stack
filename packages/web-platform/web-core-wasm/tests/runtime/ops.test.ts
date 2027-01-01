// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The TypeScript reader against the Rust writer's fixture, the skip rule, and
// every malformed-buffer case.

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { expect, rstest, test } from '@rstest/core';

import {
  Opcode,
  type TextCursor,
  UiOpDecodeError,
  type UiOpDecodeReason,
  UiOpFlush,
  type UiOpVisitor,
} from '../../ts/ops.ts';
import { ScrollOpcode } from '../../ts/scroll/ops.ts';
import { dump } from '../support/dump.ts';
import { Encoder } from '../support/encoder.ts';

const data = path.resolve(import.meta.dirname, '../data');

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
  const decode = rstest.spyOn(TextDecoder.prototype, 'decode');
  try {
    expect(flush.string(0)).toBe('id');
    expect(flush.string(0)).toBe('id');
    expect(decode).toHaveBeenCalledTimes(1);
    flush.string(1);
    expect(decode).toHaveBeenCalledTimes(2);
  } finally {
    decode.mockRestore();
  }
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

test('the next line of a text is found past runs that were not read', () => {
  const buffer = new Encoder().setText(3, [
    {
      baseline: 12,
      runs: [
        { x: 1, width: 2, text: 'ab', style: '' },
        { x: 3, width: 4, text: 'cd', style: '' },
      ],
    },
    { baseline: 30, runs: [{ x: 5, width: 6, text: 'ef', style: '' }] },
  ]).finish();
  const second: unknown[] = [];
  const visitor = {
    setText(_id: number, text: TextCursor): void {
      text.nextLine();
      text.nextLine();
      second.push(text.baseline, text.runCount, text.nextRun(), text.text);
    },
    finish(): void {},
  } as Partial<UiOpVisitor> as UiOpVisitor;
  new UiOpFlush(buffer).visit(visitor);
  expect(second).toStrictEqual([30, 1, true, 'ef']);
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
