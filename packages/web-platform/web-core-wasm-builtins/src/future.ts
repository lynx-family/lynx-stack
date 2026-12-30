// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// One host-backed operation, usable either way. Nothing is installed as a
// global.
//
// # What lives here and what lives in the host
//
// The host owns the operation. It registered it under a number, and that
// number is the whole of what crosses the boundary: a future cannot be handed
// over as itself, and what it settles to is taken by the same number once it
// has.
//
// This side owns the two shapes a realm asks for it in, and the fact that
// they are exclusive:
//
// - `wait(timeout)` is synchronous.
// - `then` converts this Future into one Promise, once. The host delivers what
//   the operation settled to in a later task.
//
// A `wait` after that conversion is refused, and the refusal is structural
// rather than a policy: the delivery is a job, and a job cannot run inside
// another job's wait, so a `wait` on a converted Future could only ever time
// out or hang.
//
// # What a timeout is not
//
// A timed-out `wait` cancels nothing. The operation goes on, the host keeps
// it, and a later `wait` or a `then` on the same Future still answers from
// it.

import type { WebCoreWasmNative } from './native.js';

/** What `Future.wait` throws when its deadline passed. */
export class TimeoutError extends Error {
  override name = 'TimeoutError';
}

/** One Promise conversion, while the host's settle is still outstanding. */
interface Settling {
  resolve(): void;
  reject(reason: unknown): void;
}

/** One host-backed operation, waited on here or converted to a Promise. */
export interface Future {
  /** Returns once the operation has succeeded, and throws the reason of one that failed. */
  wait(milliseconds: number): void;
  then(
    onFulfilled: () => void,
    onRejected: (reason: unknown) => void,
  ): Promise<void>;
}

export interface RealmFutures {
  /** The host's number for the operation names it. */
  Future: new(id: number) => Future;
  __WebCoreWasmSettleFuture(
    id: number,
    rejected: boolean,
    value: unknown,
  ): undefined;
}

/** Makes the futures of one card. */
export function createRealmFutures(
  { settleFuture, takeFuture, waitFuture }: Pick<
    WebCoreWasmNative,
    'settleFuture' | 'takeFuture' | 'waitFuture'
  >,
): RealmFutures {
  /** Every Future converted to a Promise whose host settle has not arrived, by the host's own id. */
  const settling: Map<number, Settling> = new Map();

  class Future {
    /** The host's number for the operation. */
    readonly #id: number;
    /** The one Promise `then` converted this Future into, if it did. */
    #promise: Promise<void> | undefined;

    constructor(id: number) {
      this.#id = id;
    }

    wait(milliseconds: number): void {
      if (this.#promise !== undefined) {
        throw new TypeError('this Future is already a Promise');
      }
      if (!waitFuture(this.#id, milliseconds)) {
        throw new TimeoutError(
          `the Future did not settle within ${milliseconds} ms`,
        );
      }
      takeFuture(this.#id);
    }

    then(
      onFulfilled: () => void,
      onRejected: (reason: unknown) => void,
    ): Promise<void> {
      this.#promise ??= new Promise<void>((resolve, reject) => {
        settling.set(this.#id, { resolve, reject });
        settleFuture(this.#id);
      });
      return this.#promise.then(onFulfilled, onRejected);
    }
  }

  /**
   * Settles the Promise one Future was converted into; `value` is the host's
   * reason for a rejection.
   */
  function __WebCoreWasmSettleFuture(
    id: number,
    rejected: boolean,
    value: unknown,
  ): undefined {
    const pending = settling.get(id);
    settling.delete(id);
    if (rejected) pending?.reject(new Error(String(value)));
    else pending?.resolve();
    return undefined;
  }

  return {
    Future,
    __WebCoreWasmSettleFuture,
  };
}
