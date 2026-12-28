// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The errors the domains reject with, and the checks of the parameters a
// method cannot be run without. A node id is not checked here: whatever names
// no node is the one error `DomDomain` has for it.

import { CDPProtocolError, type SourceRange } from './types.ts';

export function fail(message: string): never {
  throw new CDPProtocolError(message, -32000);
}

export function invalid(message: string): never {
  throw new CDPProtocolError(message, -32602);
}

export function checkNumber(value: unknown, name: string): void {
  if (!Number.isFinite(value)) {
    invalid(`Invalid parameters: ${name} must be a finite number`);
  }
}

export function checkString(value: unknown, name: string): void {
  if (typeof value !== 'string') {
    invalid(`Invalid parameters: ${name} must be a string`);
  }
}

export function checkObject(value: unknown, name: string): void {
  if (typeof value !== 'object' || value === null) {
    invalid(`Invalid parameters: ${name} must be an object`);
  }
}

function offsetOf(text: string, line: number, column: number): number {
  const lines = text.split('\n');
  const row = lines[line];
  if (
    row === undefined || !Number.isInteger(column) || column < 0
    || column > row.length
  ) {
    return invalid('SourceRange out of bounds');
  }
  return lines.slice(0, line).reduce(
    (offset, before) => offset + before.length + 1,
    column,
  );
}

/** `text` with `range` replaced, and the offset the replacement starts at. */
export function replaceRange(
  text: string,
  range: SourceRange,
  replacement: string,
): { text: string; start: number } {
  checkObject(range, 'range');
  const start = offsetOf(text, range.startLine, range.startColumn);
  const end = offsetOf(text, range.endLine, range.endColumn);
  if (start > end) invalid('SourceRange start exceeds end');
  return { text: text.slice(0, start) + replacement + text.slice(end), start };
}
