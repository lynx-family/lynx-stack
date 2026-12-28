// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The `web-core-wasm:intersection-observer` ESM: the main thread's half of
// `lynx.createIntersectionObserver`, web-core's `IntersectionObserverService`
// (`ts/client/mainthread/IntersectionObserverService.ts`) over this realm's W3C
// intersection observers, the `web-core-wasm-internal:host` members
// `createIntersectionObserver`, `observeIntersection` and
// `dropIntersectionObserver`, whose entries arrive at
// `__WebCoreWasmIntersections`.
//
// Each `NativeModules.IntersectionObserverModule` call of the BTS arrives here
// as a command, and every entry the rule below lets through goes back to it. The semantics are web-core's, the
// compatibility target: its threshold normalization and the `+1e-7`
// thresholds it observes with, so that leaving an exact threshold upwards is
// reported; its margin grammar, under which `rpx` is 0; `initialRatio`
// against a target's first entry and `hasCrossedThreshold` for the rest; an
// intersection only with a positive area; and its payload.
//
// Where this differs from web-core, and why:
// - `relativeToViewport` and `relativeToScreen` both observe against the
//   implicit root, the view's viewport. web-core roots the first at its page
//   element, which fills the view, and the second at the browser's viewport;
//   this engine does not know where the view sits on a screen.
// - Every `componentId` scopes to the page: this engine creates no component
//   but the page, and the page is web-core's fallback scope.
// - No offset is subtracted from a rect: the engine's client coordinates are
//   already relative to the view, which is what web-core's offset makes its
//   own.
//
// The host observer is built at the first `observe` that finds a target, and
// a `relativeTo*` after that replaces it with one over the same targets, as
// web-core rebuilds its browser observer; the new one reports every target
// again, judged against the ratio each target kept. Selectors resolve through
// `web-core-wasm:element`'s node query, so the realm has one selector walk.

import {
  createIntersectionObserver,
  dropIntersectionObserver,
  observeIntersection,
} from 'web-core-wasm-internal:host';
import { __WebCoreWasmQueryNodes } from 'web-core-wasm:element';
import type {
  IntersectionObserverCommand,
  IntersectionObserverMargins,
  IntersectionObserverOptions,
  IntersectionObserverPayload,
  IntersectionObserverRect,
  QueryNode,
} from '../shared/background-calls.ts';

/** Sends one entry the rule let through to the BTS. */
export type IntersectionSink = (
  observerId: number,
  callbackId: number,
  payload: IntersectionObserverPayload,
) => void;

type RootType = 'element' | 'screen' | 'viewport';

interface ObservationTarget {
  callbackId: number;
  isIntersecting?: boolean;
  ratio?: number;
}

interface ObserverState {
  host: number | undefined;
  margins: IntersectionObserverMargins;
  thresholds: number[];
  initialRatio: number;
  observeAll: boolean;
  rootSelector: string | undefined;
  rootType: RootType;
  /** By node id, in the order each was first observed. */
  targets: Map<number, ObservationTarget>;
}

/** `createIntersectionObserver`'s root for the view's viewport. */
const IMPLICIT_ROOT = -1;
const UNIT_PX = 0;
const UNIT_PERCENT = 1;
/** Numbers per entry `__WebCoreWasmIntersections` is handed. */
const ENTRY_FIELDS = 16;
const BROWSER_THRESHOLD_EPSILON = 1e-7;
const MARGIN_WITH_UNIT = /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:px|%)$/;
const BARE_MARGIN = /^-?(?:\d+(?:\.\d+)?|\.\d+)$/;

/** By the observer id the BTS's manager gave. */
const observers = new Map<number, ObserverState>();
/** Each live host observer's number, to the observer it serves. */
const hostObservers = new Map<
  number,
  [observerId: number, state: ObserverState]
>();
let sink: IntersectionSink | undefined;
let disposed = false;

/** Names where entries go: `web-core-wasm:runtime` hands in its BTS transport. */
export function installIntersectionSink(send: IntersectionSink): void {
  sink = send;
}

/** web-core's: the finite thresholds in [0, 1], sorted, once each; `[0]` for none. */
export function normalizeThresholds(thresholds: unknown): number[] {
  const normalized = (Array.isArray(thresholds) ? thresholds as unknown[] : [0])
    .filter((threshold): threshold is number =>
      typeof threshold === 'number' && Number.isFinite(threshold)
      && threshold >= 0 && threshold <= 1
    )
    .sort((left, right) => left - right);
  return normalized.length > 0 ? [...new Set(normalized)] : [0];
}

/** web-core's `toBrowserThresholds`: each threshold below 1 and just above it. */
export function hostThresholds(thresholds: number[]): number[] {
  const all = new Set(thresholds);
  for (const threshold of thresholds) {
    if (threshold < 1) {
      all.add(Math.min(1, threshold + BROWSER_THRESHOLD_EPSILON));
    }
  }
  return [...all].sort((left, right) => left - right);
}

/**
 * One side's margin as the host takes it, a length and a unit (`0` px, `1`
 * %), read by web-core's `toRootMarginValue` grammar: anything else is 0px.
 */
export function marginLength(value: unknown): [length: number, unit: number] {
  if (typeof value === 'number') {
    return [Number.isFinite(value) ? value : 0, UNIT_PX];
  }
  if (typeof value !== 'string') return [0, UNIT_PX];
  const text = value.trim();
  if (MARGIN_WITH_UNIT.test(text)) {
    return [
      Number.parseFloat(text),
      text.endsWith('%') ? UNIT_PERCENT : UNIT_PX,
    ];
  }
  return BARE_MARGIN.test(text) ? [Number(text), UNIT_PX] : [0, UNIT_PX];
}

/** web-core's: whether a target's ratio moved onto, off or across a threshold. */
export function hasCrossedThreshold(
  thresholds: number[],
  previousRatio: number,
  currentRatio: number,
): boolean {
  if (previousRatio === currentRatio) return false;
  return thresholds.some((threshold) =>
    threshold === previousRatio
    || threshold === currentRatio
    || (threshold < previousRatio) !== (threshold < currentRatio)
  );
}

/** Runs one `IntersectionObserverModule` command the BTS posted. */
export function handleIntersectionCommand(
  command: IntersectionObserverCommand,
): void {
  if (disposed) return;
  switch (command.type) {
    case 'create':
      create(command.observerId, command.options);
      break;
    case 'relativeTo':
      configureRoot(
        command.observerId,
        'element',
        command.margins,
        command.selector,
      );
      break;
    case 'relativeToViewport':
      configureRoot(command.observerId, 'viewport', command.margins);
      break;
    case 'relativeToScreen':
      configureRoot(command.observerId, 'screen', command.margins);
      break;
    case 'observe':
      observe(command.observerId, command.selector, command.callbackId);
      break;
    case 'disconnect':
      disconnect(command.observerId);
      break;
  }
}

/** Drops every host observer: the realm's `__DestroyLifetime`. */
export function disposeIntersectionObservers(): void {
  disposed = true;
  for (const observerId of [...observers.keys()]) disconnect(observerId);
}

/**
 * The host's delivery for the host observer `observer`: sixteen numbers per
 * entry — the target's node id, `isIntersecting` (0 or 1), the ratio, the
 * time, then the root bounds, the bounding client rect and the
 * intersection rect, each as x, y, width, height.
 */
export function __WebCoreWasmIntersections(
  observer: number,
  entries: ArrayBuffer,
): void {
  const owner = hostObservers.get(observer);
  if (owner === undefined) return;
  const [observerId, state] = owner;
  const fields = new Float64Array(entries);
  for (let at = 0; at + ENTRY_FIELDS <= fields.length; at += ENTRY_FIELDS) {
    const node = fields[at]!;
    const target = state.targets.get(node);
    if (target === undefined) continue;
    const hasArea = fields[at + 14]! > 0 && fields[at + 15]! > 0;
    const isIntersecting = fields[at + 1] === 1 && hasArea;
    const intersectionRatio = isIntersecting ? fields[at + 2]! : 0;
    let notify: boolean;
    if (target.ratio === undefined) {
      notify = state.initialRatio < intersectionRatio;
    } else {
      notify = hasCrossedThreshold(
        state.thresholds,
        target.isIntersecting ? target.ratio : -1,
        isIntersecting ? intersectionRatio : -1,
      );
    }
    target.ratio = intersectionRatio;
    target.isIntersecting = isIntersecting;
    if (!notify) continue;
    sink?.(observerId, target.callbackId, {
      relativeRect: rectAt(fields, at + 4),
      boundingClientRect: rectAt(fields, at + 8),
      intersectionRect: isIntersecting
        ? rectAt(fields, at + 12)
        : { left: 0, right: 0, top: 0, bottom: 0 },
      intersectionRatio,
      isIntersecting,
      time: 0,
      observerId: elementIdOf(node),
    });
  }
}

function rectAt(fields: Float64Array, at: number): IntersectionObserverRect {
  const left = fields[at]!, top = fields[at + 1]!;
  return {
    left,
    right: left + fields[at + 2]!,
    top,
    bottom: top + fields[at + 3]!,
  };
}

function create(
  observerId: number,
  options: IntersectionObserverOptions,
): void {
  disconnect(observerId);
  const initialRatio = options.initialRatio;
  observers.set(observerId, {
    host: undefined,
    margins: { left: 0, right: 0, top: 0, bottom: 0 },
    thresholds: normalizeThresholds(options.thresholds),
    initialRatio:
      typeof initialRatio === 'number' && Number.isFinite(initialRatio)
        ? initialRatio
        : 0,
    observeAll: Boolean(options.observeAll),
    rootSelector: undefined,
    rootType: 'viewport',
    targets: new Map(),
  });
}

function configureRoot(
  observerId: number,
  rootType: RootType,
  margins: IntersectionObserverMargins,
  rootSelector?: string,
): void {
  const state = observers.get(observerId);
  if (state === undefined) return;
  state.rootType = rootType;
  state.rootSelector = rootSelector;
  state.margins = { left: 0, right: 0, top: 0, bottom: 0, ...margins };
  if (state.host === undefined) return;
  dropHost(state);
  if (state.targets.size === 0) return;
  const host = ensureHost(observerId, state);
  for (const node of [...state.targets.keys()]) {
    // A target freed since it was observed cannot be observed again.
    try {
      observeIntersection(host, node);
    } catch {
      state.targets.delete(node);
    }
  }
}

function observe(
  observerId: number,
  selector: unknown,
  callbackId: number,
): void {
  const state = observers.get(observerId);
  if (state === undefined) return;
  const targets = resolveTargets(selector, state.observeAll);
  if (targets.length === 0) return;
  const host = ensureHost(observerId, state);
  for (const node of targets) {
    if (state.targets.has(node)) continue;
    state.targets.set(node, { callbackId });
    observeIntersection(host, node);
  }
}

function disconnect(observerId: number): void {
  const state = observers.get(observerId);
  if (state === undefined) return;
  dropHost(state);
  state.targets.clear();
  observers.delete(observerId);
}

function ensureHost(observerId: number, state: ObserverState): number {
  if (state.host !== undefined) return state.host;
  const { top, right, bottom, left } = state.margins;
  const host = createIntersectionObserver(
    resolveRoot(state),
    new Float64Array(
      [top, right, bottom, left].flatMap((side) => marginLength(side)),
    ).buffer,
    new Float64Array(hostThresholds(state.thresholds)).buffer,
  );
  state.host = host;
  hostObservers.set(host, [observerId, state]);
  return host;
}

function dropHost(state: ObserverState): void {
  if (state.host === undefined) return;
  hostObservers.delete(state.host);
  dropIntersectionObserver(state.host);
  state.host = undefined;
}

function resolveRoot(state: ObserverState): number {
  if (state.rootType !== 'element' || state.rootSelector === undefined) {
    return IMPLICIT_ROOT;
  }
  return resolveTargets(state.rootSelector, false)[0] ?? IMPLICIT_ROOT;
}

/**
 * web-core's selector rule: a selector that starts with `#` is a CSS
 * selector over the page, the page itself included, in document order; any
 * other is a unique id, digits only.
 */
function resolveTargets(selector: unknown, all: boolean): number[] {
  if (typeof selector !== 'string') return [];
  const unique = !selector.startsWith('#');
  if (unique && !/^\d+$/.test(selector)) return [];
  return selectNodes(unique ? 2 : 0, selector, unique || !all, 'unique_id')
    .map((node) => node['unique_id'])
    .filter((id): id is number => typeof id === 'number');
}

function elementIdOf(node: number): string {
  const id = selectNodes(2, String(node), true, 'id')[0]?.['id'];
  return typeof id === 'string' ? id : '';
}

/** The page's nodes a selection token picks, with one field each. */
function selectNodes(
  type: 0 | 2,
  identifier: string,
  firstOnly: boolean,
  field: string,
): QueryNode[] {
  let answer;
  try {
    answer = __WebCoreWasmQueryNodes({
      operation: 'fields',
      token: {
        type,
        identifier,
        component_id: '',
        first_only: firstOnly,
        root_unique_id: undefined,
      },
      params: [field],
    }) as { data?: QueryNode | QueryNode[] | null } | undefined;
  } catch {
    return [];
  }
  const data = answer?.data;
  if (data === undefined || data === null) return [];
  return Array.isArray(data) ? data : [data];
}
