// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// `lynx.fetchBundle`: the handle native answers with, over one plain host
// fetch and the `future.ts` `Future` it answers with.
//
// `fetchResource(url)` is a fetch and nothing else, the same thing that
// happens to an image source: this side learns that a URL was fetched and
// never what came back. Whether those bytes were a Lynx container whose
// sections are now loadable is the host's business, settled before the fetch
// completes. Everything Lynx-shaped about a `fetchBundle` lives here.
//
// It is not a Promise. Native's `ResponsePromise` is a host object with
// exactly `wait(seconds)` and `then(callback)`, `.then` answers `undefined`,
// and there is no chaining, so this builds that object rather than wrapping
// one.
//
// `.then` is the one conversion of the Future into its Promise, so a `wait`
// after a `then` throws a `TypeError`, `future.ts`'s structural
// refusal.
//
// Nothing here remembers a URL; the host does, and answers a repeat fetch
// at once, so its handle is settled in the same job. That is what native's
// `FindTemplateBundle` and web-core's promise cache both are, and what
// `rLynxPrepareLazyBundleMTS` depends on: its `lynx.loadScript('main-thread')`
// and `__LoadStyleSheet('CSS')` have to have run before the `callLepusMethod`
// reply reaches BTS. A callback on a handle this realm already holds the
// record for therefore runs inline, as native's `LynxActor::Act` runs it.
//
// Only the main-thread realm has this handle: the background thread's
// `lynx.fetchBundle` is web-core's, a promise.

import { type Future, type RealmFutures, TimeoutError } from './future.js';
import type { WebCoreWasmNative } from './native.js';

/** One settled fetch, as native spells it. */
export interface BundleInfo {
  /**
   * The string the caller passed, echoed. ReactLynx uses it as the
   * `bundleName` of every later `loadScript` and `__LoadStyleSheet`, and keys
   * its own cache by the same string, so the two have to stay equal.
   */
  url: string;
  /** `0` for a fetch that succeeded, `-1` for a failure, `-2` for a `wait` timeout. */
  code: number;
  error_msg: string;
}

/** The handle `lynx.fetchBundle` answers with: native's two members, and nothing else. */
export interface BundleHandle {
  wait(seconds: number): BundleInfo;
  then(callback: (info: BundleInfo) => void): void;
}

/** What a `wait` that ran out its deadline answers: native's record, word for word. */
function timedOut(url: string, seconds: number): BundleInfo {
  return {
    url,
    code: -2,
    error_msg:
      `ResponsePromise wait timeout after ${seconds} seconds for url: ${url}`,
  };
}

/** The host's reason for a rejected fetch, as text. */
function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Makes the `fetchBundle` of one card. `report` is how the realm reports a
 * callback that threw, `_ReportError`.
 */
export function createBundleFetches(
  { fetchResource }: Pick<WebCoreWasmNative, 'fetchResource'>,
  { Future }: Pick<RealmFutures, 'Future'>,
  report: (error: unknown) => void,
) {
  function run(callback: (info: BundleInfo) => void, info: BundleInfo) {
    // In its own try/catch: one callback that throws neither stops the ones
    // behind it nor ends the realm, exactly as a listener does.
    try {
      callback(info);
    } catch (error) {
      report(error);
    }
  }

  /**
   * `lynx.fetchBundle(url)`: one fetch of that URL, or the record of one this
   * view already fetched.
   *
   * Nothing is remembered here: `true` is the *fetcher* saying it already
   * holds that URL, which makes the handle settled from the start, so a
   * `.then` on it runs inline. A number is the id of the host future a fetch
   * that had to be made settles through.
   */
  function fetchBundle(url: string): BundleHandle {
    /**
     * Set once the fetch has settled: whichever of a `wait` or the Future's
     * Promise got the outcome first writes it, and every later reader answers
     * out of it.
     */
    let info: BundleInfo | undefined;
    function settle(code: number, error_msg = ''): BundleInfo {
      info ??= { url, code, error_msg };
      return info;
    }

    const started = fetchResource(url);
    if (started === true) {
      const held = settle(0);
      return {
        wait: () => held,
        then(callback) {
          run(callback, held);
        },
      };
    }
    const future: Future = new Future(started);

    return {
      wait(seconds) {
        if (info) return info;
        try {
          // Seconds here, milliseconds there.
          future.wait(seconds * 1000);
        } catch (error) {
          // The timeout cancelled nothing: the operation went back into the
          // host's table, so a later `wait` or `then` still sees the result.
          if (error instanceof TimeoutError) return timedOut(url, seconds);
          // The realm refusing the call, the `TypeError` a `wait` after a
          // `then` gets, is not this fetch's outcome.
          if (error instanceof TypeError) throw error;
          // A rejected fetch: native's `-1`, carrying the host's reason.
          return settle(-1, reasonOf(error));
        }
        return settle(0);
      },
      then(callback) {
        if (info) {
          run(callback, info);
          return;
        }
        // Each callback is a reaction of the Future's one Promise and has a
        // try/catch of its own, so none of them can become an unhandled
        // rejection.
        void future.then(
          () => {
            run(callback, settle(0));
          },
          reason => {
            run(callback, settle(-1, reasonOf(reason)));
          },
        );
      },
    };
  }

  return { fetchBundle };
}
