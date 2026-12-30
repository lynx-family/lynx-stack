// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The state the engine realm's host modules read: the card's `Engine`, the
// page's base URL, the URLs of the containers installed so far, the bytes of the
// bundle's custom sections, and the realm's own entry point the host calls (a
// dispatch segment).
//
// The program (`../index.ts`) fills it before it makes the realm
// (`../realm.ts`), which hands over its entry point as it is made.
// Nothing here runs JavaScript of a card.
//
// The engine's clock is the base of the times in messages
// (`ts/shared/message-time.ts`): the events the page reports then need no
// conversion, and the start times the engine writes in a flush are on it.

import type { Engine } from '../../engine/web_core_wasm.js';
import { toMessageTime } from '../../shared/message-time.js';
import type { CardHost } from '../card-host.js';

/** The realm's exports the host calls into, by name. */
export interface RealmEntries {
  dispatchEvent(...args: unknown[]): number;
}

export interface EngineContext {
  engine: Engine | undefined;
  baseUrl: string;
  fetched: Set<string>;
  /** The bundle's `CustomSections` section: UTF-16 JSON text. */
  customSections: Uint8Array | undefined;
  entries: RealmEntries | undefined;
  timeOrigin: number;
  commitScheduled: boolean;
  engineEventsScheduled: boolean;
  postFlush(bytes: Uint8Array | undefined): void;
  /** The engine or the program failed: nothing more is run of the card. */
  failed: boolean;
  /** The card is closed, and its engine is freed. */
  ended: boolean;
}

/** The engine's clock, in milliseconds. */
export function engineTime(): number {
  return toMessageTime(performance.now());
}

/** The state of one card, and its two parts that are there only while the card runs. */
export interface RealmContext {
  context: EngineContext;
  /** The card's engine; throws before there is one and once the card is closed. */
  engine(): Engine;
  /** The realm's entry points; throws before the realm is made. */
  entries(): RealmEntries;
}

/** Makes the state of one card. */
export function createContext(
  { closed }: Pick<CardHost, 'closed'>,
): RealmContext {
  const context: EngineContext = {
    engine: undefined,
    baseUrl: '',
    fetched: new Set(),
    customSections: undefined,
    entries: undefined,
    timeOrigin: performance.now(),
    commitScheduled: false,
    engineEventsScheduled: false,
    postFlush: () => {},
    failed: false,
    ended: false,
  };

  function engine(): Engine {
    if (context.ended) throw closed;
    if (context.engine === undefined) {
      throw new Error('the realm called the host before the engine exists');
    }
    return context.engine;
  }

  function entries(): RealmEntries {
    if (context.entries === undefined) {
      throw new Error(
        'the host called the realm before its built-ins were evaluated',
      );
    }
    return context.entries;
  }

  return { context, engine, entries };
}
