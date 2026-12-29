// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The `web-core-wasm:performance` ESM: the pipeline hooks of
// `lynx.performance`. It imports nothing: the runtime hands it the host members
// of its realm.
//
// The hooks unpack the options object ReactLynx passes into primitive
// arguments, so no object crosses into the host.
//
// Lynx's legacy Timing API (`addTimingListener`, `removeTimingListener`,
// `removeAllTimingListener`, `nativeApp.markTiming`) is deliberately absent.

/** What `_generatePipelineOptions` answers and `_onPipelineStart` reads. */
export interface PipelineOptions {
  pipelineID: string;
  needTimestamps: boolean;
  pipelineOrigin?: string;
  dsl?: string;
  stage?: string;
}

/** The four host members the pipeline hooks are written over. */
export interface PipelineHost {
  generatePipelineId(): number;
  onPipelineStart(
    id: number,
    origin: string,
    dsl: string,
    stage: string,
    needTimestamps: 0 | 1,
  ): void;
  markPipelineTiming(id: number, key: string): void;
  bindPipelineTimingFlag(id: number, flag: string): void;
}

/**
 * A pipeline id as the host takes one: the integer the decimal string
 * `_generatePipelineOptions` answered names, or `0` — "none" — for
 * anything else.
 */
export function pipelineNumber(id: unknown): number {
  const number = Number(id);
  return Number.isSafeInteger(number) && number > 0 ? number : 0;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** `lynx.performance`'s four pipeline hooks, over `host`. */
export function createPipelineHooks(host: PipelineHost) {
  return {
    /** A fresh pipeline, which carries no timestamps until a flag says so. */
    _generatePipelineOptions(): PipelineOptions {
      return {
        pipelineID: String(host.generatePipelineId()),
        needTimestamps: false,
      };
    },
    /** Opens the pipeline's record: its start, origin, `dsl` and `stage`. */
    _onPipelineStart(
      pipelineID: unknown,
      options?: Partial<PipelineOptions> | null,
    ) {
      host.onPipelineStart(
        pipelineNumber(pipelineID),
        text(options?.pipelineOrigin),
        text(options?.dsl),
        text(options?.stage),
        options?.needTimestamps ? 1 : 0,
      );
    },
    /** One framework mark (`diffVdomStart`, `mtsRenderEnd`, …), taken now. */
    _markTiming(pipelineID: unknown, key: unknown) {
      host.markPipelineTiming(pipelineNumber(pipelineID), String(key));
    },
    /** The pipeline reports `flag`, and so carries timestamps. */
    _bindPipelineIdWithTimingFlag(pipelineID: unknown, flag: unknown) {
      host.bindPipelineTimingFlag(pipelineNumber(pipelineID), String(flag));
    },
  };
}
