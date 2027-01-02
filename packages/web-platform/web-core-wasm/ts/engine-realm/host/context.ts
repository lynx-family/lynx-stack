// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The state the engine realm's host modules read: the card's `Engine`, the
// page's base URL, the URLs of the containers installed so far, the bytes of the
// bundle's custom sections, and the realm's own entry point the host calls
// (`dispatchEvent`).
//
// The program (`../index.ts`) fills it before it makes the realm
// (`../realm.ts`), which hands over its entry point as it is made.
// Nothing here runs JavaScript of a card.
//
// The engine's clock is the base of the times in messages
// (`ts/shared/message-time.ts`): the events the page reports then need no
// conversion, and the start times the engine writes in a flush are on it.

import type { Engine } from '../../engine/web_core_wasm.js';
import type { ExposureRecord } from '../../runtime/protocol.js';
import { toMessageTime } from '../../shared/message-time.js';
import type { CardHost } from '../card-host.js';
import type { CustomSectionsRecord } from '../container-sources.js';

export interface EngineContext {
  engine: Engine | undefined;
  baseUrl: string;
  fetched: Set<string>;
  /** Wrapped JS function bodies of all installed containers, keyed by absolute section URL. */
  sources: Map<string, string>;
  /** The card's parsed `CustomSections` record (`lynx.getCustomSectionSync`). */
  customSections: CustomSectionsRecord;
  /** The realm's own entry points, which it hands over as it is made. */
  dispatchEvent(...args: unknown[]): boolean;
  sendExposureRecords(records: ExposureRecord[]): void;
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
}

/** Makes the state of one card. */
export function createContext(
  { closed }: Pick<CardHost, 'closed'>,
): RealmContext {
  const context: EngineContext = {
    engine: undefined,
    baseUrl: '',
    fetched: new Set(),
    sources: new Map(),
    customSections: undefined,
    dispatchEvent: () => false,
    sendExposureRecords: () => undefined,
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

  return { context, engine };
}
