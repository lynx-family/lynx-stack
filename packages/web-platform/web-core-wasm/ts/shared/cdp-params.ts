// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The protocol's error, and the checks of the parameters a method cannot be run
// without, for both halves of the inspector: its domains on the page
// (`ts/cdp/`) and what reads the engine (`ts/engine-worker/inspector.ts`). A
// node id is not checked here: whatever names no node is the one error the DOM
// domain has for it.

/** The protocol's error: -32000 for what cannot be answered, -32601 for a method that is none, -32602 for invalid parameters. */
export class CDPProtocolError extends Error {
  readonly code: number;

  constructor(message: string, code = -32000) {
    super(message);
    this.name = 'CDPProtocolError';
    this.code = code;
  }
}

export const NO_NODE = 'Could not find node with given id';
export const NOT_AN_ELEMENT = 'Node is not an Element';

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
