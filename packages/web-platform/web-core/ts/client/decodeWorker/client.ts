// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/**
 * What a page needs to load bundles through the worker of
 * `@lynx-js/web-core/decode-worker`: the messages, the section labels, and the
 * `fetch` event that lets a listener on the page answer a request.
 *
 * Wait for the {@link ReadyMessage} before posting the first
 * {@link LoadTemplateMessage}. Importing this module starts no worker and loads
 * no Wasm.
 *
 * The worker decodes `StyleInfo` with a Wasm module that only
 * `@lynx-js/web-core/client` gives it. List `StyleInfo` in
 * {@link LoadTemplateMessage.rawSections} when another page side starts the
 * worker, otherwise the load does not finish. The `markupStyles` request has the
 * same requirement.
 *
 * @example
 * ```ts
 * // decode.worker.ts
 * import '@lynx-js/web-core/decode-worker';
 *
 * // page.ts
 * import {
 *   TemplateSectionLabel,
 *   dispatchFetchEvent,
 *   templateAcceptHeader,
 * } from '@lynx-js/web-core/decode-worker/client';
 * import type {
 *   LoadTemplateMessage,
 *   MainMessage,
 * } from '@lynx-js/web-core/decode-worker/client';
 *
 * const rawSections = [TemplateSectionLabel.StyleInfo] as const;
 * type Message = MainMessage<typeof rawSections[number]>;
 *
 * async function load(worker: Worker, view: EventTarget, url: string) {
 *   const answered = await dispatchFetchEvent(
 *     view,
 *     new Request(url, { headers: { Accept: templateAcceptHeader } }),
 *   );
 *   const message: LoadTemplateMessage = {
 *     type: 'load',
 *     url,
 *     fetchUrl: url,
 *     transformVW: false,
 *     transformVH: false,
 *     transformREM: false,
 *     transformSP: false,
 *     rawSections,
 *     ...(answered && { response: answered.response }),
 *   };
 *   worker.postMessage(message, answered?.transfer ?? []);
 * }
 *
 * function onMessage({ data: message }: MessageEvent<Message>) {
 *   if (
 *     message.type === 'section'
 *     && message.label === TemplateSectionLabel.StyleInfo
 *   ) {
 *     const styleInfo: Uint8Array = message.data;
 *   }
 * }
 * ```
 *
 * @experimental The messages follow the needs of `@lynx-js/web-core` and may
 * change in a minor release.
 *
 * @packageDocumentation
 */

export { TemplateSectionLabel, templateAcceptHeader } from '../../constants.js';
export {
  dispatchFetchEvent,
  LynxFetchEvent,
  transferResponse,
} from '../mainthread/LynxFetchEvent.js';
export type {
  LynxFetchEventInit,
  TransferableResponse,
} from '../mainthread/LynxFetchEvent.js';
export type {
  DecodedSectionData,
  DecodedSectionMessage,
  DecodeWorkerMessage,
  DoneMessage,
  ErrorMessage,
  HeartbreakMessage,
  LoadTemplateMessage,
  MainMessage,
  MarkupSourceMessage,
  MarkupStylesMessage,
  RawSectionMessage,
  ReadyMessage,
  SectionMessage,
  WorkerMessage,
} from './types.js';
export type {
  ResponseBodyPortMessage,
  TransferredResponse,
  TransferredResponseBody,
} from '../../types/FetchEvent.js';
export type { PageConfig } from '../../types/PageConfig.js';
export type { DecodedStyleSheet } from '../../../binary/client/client.js';
