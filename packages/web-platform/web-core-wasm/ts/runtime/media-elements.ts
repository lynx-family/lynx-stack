// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The elements of one view that the main thread runs and the engine has no
// component for: every `x-webview` (`web-view.ts`) and `x-audio-tt`
// (`audio-player.ts`), by their node numbers.
//
// The applier makes the element of the kind and reports the node, its
// parameters and its end; what the element fires goes to the engine as an
// event of the node, and a UI method of it (`main-thread-methods.ts`) is
// answered here with web-core's codes. A node the applier does not hold, a web
// view with no box, answers `NO_UI_FOR_NODE`.

import { Kind } from '../ops.ts';
import { AudioPlayer } from './audio-player.ts';
import type { ElementMethod } from './main-thread-methods.ts';
import type { MethodAnswer } from './protocol.ts';
import { type ReportEvent, WebView } from './web-view.ts';

/** web-core's `ErrorCode` (`ts/constants.ts`). */
const SUCCESS = 0;
const METHOD_NOT_FOUND = 3;
const PARAM_INVALID = 4;
const NO_UI_FOR_NODE = 6;

export class MediaElements {
  readonly #report: (id: number, ...event: Parameters<ReportEvent>) => void;
  readonly #elements = new Map<number, WebView | AudioPlayer>();

  constructor(report: (id: number, ...event: Parameters<ReportEvent>) => void) {
    this.#report = report;
  }

  /** Node `id` was made, as `element` of `kind`. */
  add(id: number, kind: Kind, element: HTMLElement): void {
    const report: ReportEvent = (...event) => {
      this.#report(id, ...event);
    };
    if (kind === Kind.WebView) {
      this.#elements.set(id, new WebView(element as HTMLIFrameElement, report));
    } else if (kind === Kind.Audio) {
      this.#elements.set(
        id,
        new AudioPlayer(element as HTMLAudioElement, report),
      );
    }
  }

  remove(id: number): void {
    this.#elements.get(id)?.dispose();
    this.#elements.delete(id);
  }

  parameterChanged(id: number, name: string, value: string | null): void {
    this.#elements.get(id)?.parameterChanged(name, value);
  }

  /** Runs a UI method; `params` is JSON text. */
  call(target: number | null, method: string, params: string): MethodAnswer {
    const element = target === null ? undefined : this.#elements.get(target);
    if (element === undefined) return { code: NO_UI_FOR_NODE, data: undefined };
    const methods: Readonly<Partial<Record<string, ElementMethod>>> =
      element.methods;
    const run = Object.hasOwn(methods, method) ? methods[method] : undefined;
    if (run === undefined) return { code: METHOD_NOT_FOUND, data: undefined };
    try {
      return {
        code: SUCCESS,
        data: run((JSON.parse(params) ?? {}) as Record<string, unknown>),
      };
    } catch (error) {
      console.error(
        '[lynx-web] invokeUIMethod: apply method failed with',
        error,
      );
      return { code: PARAM_INVALID, data: undefined };
    }
  }

  dispose(): void {
    for (const id of [...this.#elements.keys()]) this.remove(id);
  }
}
