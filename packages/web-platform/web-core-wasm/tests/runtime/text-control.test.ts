// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Which answers of the engine the control of a text field applies
// (`ts/text-control.ts`), and what of the focus and the selection it reports. The
// test plays the engine, in the orders a round trip can produce
// (`docs/text-field.md`, "The contract").
//
// An edit of the user is made here as the browser leaves it: the value and the
// caret changed, and then an `input` event. What a real key, a composition, a
// filter and the undo history do is in `tests/web-core-wasm/text-control.spec.ts`
// of `web-core-e2e`, because jsdom has no editing.

import { page } from '../support/jsdom.ts';

import { beforeEach, expect, test } from '@rstest/core';

import type { FieldReport } from '../../ts/runtime/protocol.ts';
import { TextControl } from '../../ts/text-control.ts';

let control: TextControl;
let reports: FieldReport[];

beforeEach(() => {
  document.body.replaceChildren();
  reports = [];
  control = new TextControl(document.createElement('input'), (report) => {
    reports.push(report);
  });
  document.body.append(control.element);
  control.setFocused(true);
  // The engine's first value is its first write for a script.
  control.setValue('abc', 3, 3, { version: 1, seen: 0 });
  return () => {
    control.dispose();
  };
});

function take(): FieldReport[] {
  return reports.splice(0);
}

/** Types `text` at the caret; the report of it. */
function type(text: string): FieldReport & { type: 'edit' } {
  const { element } = control;
  element.setRangeText(
    text,
    element.selectionStart!,
    element.selectionEnd!,
    'end',
  );
  element.dispatchEvent(
    new page.InputEvent('input', { inputType: 'insertText', data: text }),
  );
  const [report, ...more] = take();
  expect(more).toEqual([]);
  if (report?.type !== 'edit') throw new Error('no edit was reported');
  return report;
}

const state = (): unknown[] => [
  control.element.value,
  control.element.selectionStart,
  control.element.selectionEnd,
];

test('a script\'s write applies and is not reported', () => {
  expect(state()).toEqual(['abc', 3, 3]);
  expect(take()).toEqual([]);
});

test('a report names the write it follows, and its correction applies unreported', () => {
  const edit = type('d');
  expect(edit).toMatchObject({ version: 1, value: 'abcd' });
  control.setValue('abc', 3, 3, { version: 1, seen: edit.seq });
  expect(state()).toEqual(['abc', 3, 3]);
  expect(take()).toEqual([]);
});

test('an answer to an older report waits for that to the last one', () => {
  const [first, last] = [type('e'), type('f')];
  control.setValue('abc', 3, 3, { version: 1, seen: first.seq });
  expect(state()[0]).toBe('abcef');
  control.setSelection(0, 2, { version: 1, seen: first.seq });
  expect(state()).toEqual(['abcef', 5, 5]);
  control.setValue('abc', 3, 3, { version: 1, seen: last.seq });
  expect(state()[0]).toBe('abc');
  control.setSelection(0, 2, { version: 1, seen: last.seq });
  expect(state()).toEqual(['abc', 0, 2]);
  expect(take()).toEqual([]);
});

test('a script\'s write applies over a key it had not seen, whose report has the older version', () => {
  const unseen = type('g');
  control.setValue('', 0, 0, { version: 2, seen: unseen.seq - 1 });
  expect(state()).toEqual(['', 0, 0]);
  const next = type('h');
  expect([unseen.version, next.version, next.value]).toEqual([1, 2, 'h']);
});

test('a focus the engine moves is not reported', () => {
  control.setFocused(false);
  expect(document.activeElement).toBe(document.body);
  control.setFocused(true);
  control.setFocused(true);
  expect(document.activeElement).toBe(control.element);
  expect(take()).toEqual([]);
});

test('a disposed control does not follow the document\'s selection', () => {
  const { element } = control;
  const selectionChange = (): void => {
    document.dispatchEvent(new page.Event('selectionchange'));
  };
  element.selectionStart = 1;
  selectionChange();
  expect(take()).toMatchObject([{ type: 'select', start: 1, end: 3 }]);
  control.dispose();
  element.selectionStart = 2;
  selectionChange();
  expect(take().filter(({ type }) => type === 'select')).toEqual([]);
});
