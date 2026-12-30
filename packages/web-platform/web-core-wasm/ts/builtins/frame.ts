// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What a `frame` element does in the realm that holds its handle — the parent
// half of a nested card.
//
// The `frame` custom element holds the
// nested page in its shadow root, which belongs to the card rendered under
// it: letting go of a card frees its page, and the next card gets a fresh
// one. Which card renders, what that card is given, and when it is let go
// of, is decided here. The listener table invites the realm that holds the
// frame's handle to its connection events, so a frame a card created is that
// card's to load and let go of, at any depth, as each web-core nested
// `lynx-view` hears its own `connectedCallback` and `disconnectedCallback`.
//
// A `null`, empty or unchanged `src` does nothing, as native's
// `FrameElement::OnSetSrc` and web-core's `LynxView` both keep the running
// card. A load always starts in a later microtask, so a start is never inside
// the `__SetAttribute` that asked for it.
//
// Every boot reads the last `data` and `global-props` written, as web-core's
// `LynxView` renders every card with its current `initData` and
// `globalProps`; native boots a new `src` with none, and this follows
// web-core. A disconnection lets go of the card and a
// connection loads it again, as web-core's `LynxView` does, so moving a
// frame re-renders it. A frame whose handle is collected while it still has
// a card lets go of it too, through a `FinalizationRegistry`, so no orphan
// child is left running on its timers.
//
// Letting go waits for the child's `done` before `resetFrame` frees the
// nested page, because the card's last `disexposure` records are dispatched
// at its elements, which must still be live. A new `src`'s card boots only
// into the fresh page.
//
// Every step checks that the frame still wants this load: a later `src` or a
// teardown bumps the frame's generation, and a fetch, an import or a card's
// boot that settles for an earlier one starts nothing.
//
// A failure in the child reports there, and its `boot` hands `done` a
// `false` for it, so nothing here reports it a second time. What fails here
// is one diagnostic naming `src`; nothing ends, and the frame stays empty.
//
// The per-frame state lives on the handle, under a symbol of this module. A
// state holds no handle, so the sets that list states for
// `__WebCoreWasmCloseFrames` keep none alive.

import type { Diagnostics } from './diagnostics.ts';
import type { RealmFutures } from './future.ts';
import type { MainThreadRuntime } from './main-thread-runtime.ts';
import type {
  ShadowRealm,
  ShadowRealmGlobal,
  WebCoreWasmNative,
} from './native.ts';

/**
 * `frame-boot.ts`'s `boot`, as the child's wrapped function: `done`,
 * which crosses as a wrapped function of this realm, is called once the
 * card's boot is over, with whether it ran through.
 */
type Boot = (
  frameId: number,
  url: string,
  src: string,
  initData: string,
  globalProps: string,
  systemInfo: string,
  beforeEntry: string,
  done: (booted: boolean) => void,
) => void;

/**
 * `frame-boot.ts`'s `dispose`, as the child's wrapped function: `done`,
 * which crosses as a wrapped function of this realm, is called once the
 * card's last exposure list is posted.
 */
type Dispose = (done: () => void) => void;

/**
 * `frame-boot.ts`'s `updateData` or `updateGlobalProps`, as the child's
 * wrapped function: the new value as JSON text.
 */
type Update = (json: string) => void;

/** One frame's card. */
interface FrameState {
  /** Bumped by every load and every teardown; a load of an earlier one is stale. */
  generation: number;
  /** The card the frame shows or is to show, or `null` before its first `src`. */
  src: string | null;
  /** Whether a load was started and not torn down: fetching, importing or booted. */
  loaded: boolean;
  /** The realm the current load created. */
  realm: ShadowRealm | undefined;
  /** The current child's `dispose`, once its import settled. */
  dispose: Dispose | undefined;
  /**
   * The `data` every boot reads, as JSON text: the last plain object
   * written, `{}` before any and after a removal.
   */
  data: string;
  /** The `global-props` every boot reads, as `data` keeps it. */
  globalProps: string;
  /** The current child's `updateData`, once it booted. */
  updateData: Update | undefined;
  /** The current child's `updateGlobalProps`, once it booted. */
  updateGlobalProps: Update | undefined;
  /**
   * The cards this frame let go of whose last exposure list is still owed:
   * while there is one, the nested page is not reset and no load starts.
   */
  owed: number;
  /** What waits for the reset: a load's start, a realm's `__WebCoreWasmCloseFrames`. */
  afterReset: (() => void)[];
}

const stateSymbol = Symbol('frameState');

interface FrameHandle {
  [stateSymbol]?: FrameState;
}

/**
 * Whether `json` is the text of a plain object: a non-null, non-array
 * object, the one value a card's `data` and `global-props` can be.
 */
function isPlainObjectText(json: string): boolean {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return false;
  }
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export type Frames = ReturnType<typeof createFrames>;

/**
 * Makes the frames of one card. `runtime` is read when a load starts, so it may
 * be made after them.
 */
export function createFrames(
  scope: object,
  { fetchResource, resetFrame, resolveUrl }: Pick<
    WebCoreWasmNative,
    'fetchResource' | 'resetFrame' | 'resolveUrl'
  >,
  { reportError }: Pick<Diagnostics, 'reportError'>,
  { Future }: Pick<RealmFutures, 'Future'>,
  runtime: Pick<
    MainThreadRuntime,
    'SystemInfo' | '__WebCoreWasmNativeModuleEsmsBeforeEntry'
  >,
) {
  /** Every state with a load started and not torn down. */
  const loaded: Set<FrameState> = new Set();

  /** Every state whose nested page waits for a closed card's last list. */
  const owing: Set<FrameState> = new Set();

  /**
   * A collected frame handle's card goes with it. The frame is freed with its
   * handle, its nested page with it, so nothing is reset.
   */
  const collected = new FinalizationRegistry((state: FrameState) => {
    close(state, () => undefined);
  });

  /**
   * The state of the frame `handle`, made on the first write that needs one —
   * a `src`, or a `data` or `global-props` written before any `src` — and
   * registered so that the handle's collection lets go of its card.
   */
  function stateFor(handle: object): FrameState {
    const frame = handle as FrameHandle;
    let state = frame[stateSymbol];
    if (state === undefined) {
      state = {
        generation: 0,
        src: null,
        loaded: false,
        realm: undefined,
        dispose: undefined,
        data: '{}',
        globalProps: '{}',
        updateData: undefined,
        updateGlobalProps: undefined,
        owed: 0,
        afterReset: [],
      };
      frame[stateSymbol] = state;
      collected.register(handle, state);
    }
    return state;
  }

  /**
   * The frame `handle` (node `frameId`) was given `src`: `null` for a removed
   * attribute, otherwise the written value, stringified. Only a non-empty `src`
   * other than the frame's current one does anything.
   */
  function frameSourceChanged(
    handle: object,
    frameId: number,
    src: string | null,
  ): undefined {
    if (src === null || src === '') return undefined;
    const state = stateFor(handle);
    if (src === state.src) return undefined;
    if (state.src !== null) teardown(handle, frameId, state);
    state.src = src;
    load(frameId, state, src);
    return undefined;
  }

  /**
   * The frame `handle` was given `name`, `data` or `global-props`: `null` for
   * a removed attribute, otherwise the text the attribute now holds. The state
   * is on the handle, and an update goes to the card the frame booted, so no
   * node id is needed.
   *
   * Text that parses to a plain object becomes what every later boot reads,
   * and is handed to the card at once if it booted; anything else is ignored.
   * A removal makes what a later boot reads `{}` and leaves the running card
   * as it is.
   */
  function frameDataChanged(
    handle: object,
    name: 'data' | 'global-props',
    json: string | null,
  ): undefined {
    if (json === null) {
      const state = (handle as FrameHandle)[stateSymbol];
      if (state === undefined) return undefined;
      if (name === 'data') state.data = '{}';
      else state.globalProps = '{}';
      return undefined;
    }
    if (!isPlainObjectText(json)) return undefined;
    const state = stateFor(handle);
    let update: Update | undefined;
    if (name === 'data') {
      state.data = json;
      update = state.updateData;
    } else {
      state.globalProps = json;
      update = state.updateGlobalProps;
    }
    if (update !== undefined) deliver(state, update, json);
    return undefined;
  }

  /** Hands the card's `update` a new value; what it throws names `src`. */
  function deliver(state: FrameState, update: Update, json: string): void {
    try {
      update(json);
    } catch (error) {
      report(state.src ?? '', error);
    }
  }

  /**
   * The frame `handle` (node `frameId`) was connected (`connected`) or
   * disconnected: `element-papi.ts`'s listener for the host's
   * `web-core-wasm:frameconnected`/`web-core-wasm:framedisconnected` events. A connection
   * loads its `src` again when nothing is loaded or loading — after a
   * disconnection let go of it; a disconnection lets go of its card.
   */
  function frameConnectionChanged(
    handle: object,
    frameId: number,
    connected: boolean,
  ): undefined {
    const state = (handle as FrameHandle)[stateSymbol];
    if (state === undefined) return undefined;
    if (connected) {
      if (state.src !== null && !state.loaded) load(frameId, state, state.src);
    } else if (state.loaded) {
      teardown(handle, frameId, state);
    }
    return undefined;
  }

  /**
   * Lets go of every card a frame of this realm holds, without touching the
   * document, and calls `onClosed` once every one of them, and every card
   * this realm let go of earlier whose last list is still owed, has posted
   * its last exposure list — at once when none waits for a delivery.
   * Whoever disposes of this realm calls it before `__WebCoreWasmDispose` — the
   * page's disposal as the view ends, with no
   * `onClosed`, and `frame-boot.ts`'s `dispose` before a frame's card's
   * realm closes, whose nested page the parent's `resetFrame` frees whole, so
   * it waits.
   */
  function __WebCoreWasmCloseFrames(onClosed?: () => void): undefined {
    let pending = 1;
    const arrive = () => {
      pending -= 1;
      if (pending === 0) onClosed?.();
    };
    for (const state of [...loaded]) {
      pending += 1;
      close(state, arrive);
    }
    for (const state of owing) {
      pending += 1;
      state.afterReset.push(arrive);
    }
    arrive();
    return undefined;
  }

  /**
   * Starts loading `src` into the frame: resolved against the view's base
   * once, so the fetch, the card's `__Card__` and every URL the card builds
   * under it name one absolute URL. The frame keeps `src` as written, which
   * is what a later `src` is compared against and what a failure names.
   */
  function load(frameId: number, state: FrameState, src: string): void {
    state.generation += 1;
    state.loaded = true;
    loaded.add(state);
    const generation = state.generation;
    const current = () => state.generation === generation;
    let url: string;
    let fetched: number | true;
    try {
      url = resolveUrl(src);
      fetched = fetchResource(url);
    } catch (error) {
      report(src, error);
      return;
    }
    // A card let go of may still owe its last list, its nested page not yet
    // reset: the start waits for the reset, so the new card boots into the
    // fresh page.
    const start = () => {
      if (!current()) return;
      if (state.owed > 0) state.afterReset.push(start);
      else startFrame(state, frameId, src, url, current);
    };
    if (fetched === true) {
      void Promise.resolve().then(start);
    } else {
      new Future<undefined>(fetched).then(start, error => {
        if (current()) report(src, error);
      });
    }
  }

  /**
   * Creates the frame's realm and boots the card at `url` — `src` resolved —
   * in it, with the frame's `data` and `global-props` as they stand once the
   * import settled: a write while the fetch or the import was in flight is
   * what the card boots with. A write while the card's boot is in flight is
   * handed to the card once it booted, the last one of each attribute, unless
   * it is what the card booted with. `src` as written goes along, for the `url`
   * of the frame's `load`. The card gets this realm's record of MTS ES modules to
   * import before its `root`: a frame's card has the view's modules, as native's
   * nested view inherits its parent's.
   */
  function startFrame(
    state: FrameState,
    frameId: number,
    src: string,
    url: string,
    current: () => boolean,
  ): void {
    let realm: ShadowRealm;
    try {
      realm = new (scope as ShadowRealmGlobal).ShadowRealm();
    } catch (error) {
      report(src, error);
      return;
    }
    state.realm = realm;
    Promise.all([
      realm.importValue('web-core-wasm:main-thread', 'boot'),
      realm.importValue('web-core-wasm:main-thread', 'dispose'),
      realm.importValue('web-core-wasm:main-thread', 'updateData'),
      realm.importValue('web-core-wasm:main-thread', 'updateGlobalProps'),
    ]).then(
      ([cardBoot, cardDispose, cardUpdateData, cardUpdateGlobalProps]) => {
        if (!current()) return;
        state.dispose = cardDispose as Dispose;
        const { data, globalProps } = state;
        // A `false` was reported in the child, or is a card this realm let go of
        // during its boot; there is nothing to add here, and nothing booted to
        // update: later writes reach the next boot alone.
        const booted = (ok: boolean) => {
          if (ok !== true || !current()) return;
          state.updateData = cardUpdateData as Update;
          state.updateGlobalProps = cardUpdateGlobalProps as Update;
          if (state.data !== data) {
            deliver(state, cardUpdateData as Update, state.data);
          }
          if (current() && state.globalProps !== globalProps) {
            deliver(state, cardUpdateGlobalProps as Update, state.globalProps);
          }
        };
        (cardBoot as Boot)(
          frameId,
          url,
          src,
          data,
          globalProps,
          JSON.stringify(runtime.SystemInfo),
          runtime.__WebCoreWasmNativeModuleEsmsBeforeEntry(),
          booted,
        );
      },
    ).catch(error => {
      if (current()) report(src, error);
    });
  }

  /**
   * Lets go of the frame's card: starts its disposal and, once the card has
   * posted its last exposure list, frees its nested page with what it built
   * there and the sheets it mounted on the frame's shadow root, builds the
   * next card's page, and runs what waited for the reset. Until then `frame`, the handle, is
   * held, so the frame and its nested page stay. A teardown while an earlier
   * one still waits resets once, after both. The
   * frame keeps its `src`, which a connection loads again, and its `data` and
   * `global-props`, which that load boots with.
   */
  function teardown(frame: object, frameId: number, state: FrameState): void {
    state.owed += 1;
    owing.add(state);
    close(state, () => {
      // Held until here: the frame, and the card's elements under it, stay
      // while the card's last records are dispatched.
      void frame;
      state.owed -= 1;
      if (state.owed > 0) return;
      owing.delete(state);
      try {
        resetFrame(frameId);
      } catch (error) {
        report(state.src ?? '', error);
      }
      for (const waiting of state.afterReset.splice(0)) waiting();
    });
  }

  /**
   * Makes every load of the frame stale and lets go of the realm it created:
   * the child's `dispose`, which calls `done` once its card's last exposure
   * list is posted and closes the realm. `done` runs once, at once when there is no child to dispose
   * of or its `dispose` throws.
   */
  function close(state: FrameState, done: () => void): void {
    state.generation += 1;
    state.loaded = false;
    loaded.delete(state);
    const cardDispose = state.dispose;
    state.dispose = undefined;
    state.updateData = undefined;
    state.updateGlobalProps = undefined;
    state.realm = undefined;
    let called = false;
    const once = () => {
      if (called) return;
      called = true;
      done();
    };
    if (cardDispose === undefined) {
      once();
      return;
    }
    try {
      cardDispose(once);
    } catch (error) {
      report(state.src ?? '', error);
      once();
    }
  }

  function report(src: string, error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    reportError(new Error(`frame ${src}: ${message}`));
  }

  return {
    __WebCoreWasmCloseFrames,
    frameConnectionChanged,
    frameDataChanged,
    frameSourceChanged,
  };
}
