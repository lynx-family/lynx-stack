// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type {
  HostContextProxy,
  HostMessageEvent,
} from '@lynx-js/lynx-runtime/scope';

/** Props delivered by an island host on either thread. */
export type Data = Record<string, unknown>;

/** @internal */
export type Input =
  | { kind: 'mount'; props: Data }
  | { kind: 'update'; props: Data }
  | { kind: 'globalProps'; props: Data }
  | { kind: 'message'; event: HostMessageEvent }
  | { kind: 'dispose' };

/** @internal */
export interface Packet {
  id: string;
  input: Input;
}

/** @internal */
export interface Port extends HostContextProxy {
  receive(event: HostMessageEvent): void;
}

// The MTS and BTS subscription implementations already multiplex listeners
// per message name. Each port belongs to just one runtime scope.
/** @internal */
export function createPort(send: (event: HostMessageEvent) => void): Port {
  const listeners = new Map<string, (event: HostMessageEvent) => void>();
  return {
    dispatchEvent: send,
    addEventListener(type, listener) {
      listeners.set(type, listener as (event: HostMessageEvent) => void);
    },
    removeEventListener(type, listener) {
      if (listeners.get(type) === listener) listeners.delete(type);
    },
    receive(event) {
      listeners.get(event.type)?.(event);
    },
  };
}

// Messages may outlive the input turn. Snapshot arrays and plain records,
// leaving opaque native handles alone until dispatch.
export function snapshot<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item: unknown) => snapshot(item)) as T;
  }
  if (!value || typeof value !== 'object') return value;
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== null && proto !== Object.prototype) return value;
  const copy = Object.create(proto) as Record<string, unknown>;
  for (const key of Object.keys(value)) {
    Object.defineProperty(copy, key, {
      value: snapshot((value as Record<string, unknown>)[key]),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return copy as T;
}
