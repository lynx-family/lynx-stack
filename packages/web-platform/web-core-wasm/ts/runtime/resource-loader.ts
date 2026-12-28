// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Every bundle a view fetches for its card, through web-core's decode worker.
//
// The document has one decode worker (`ts/decode-worker/`), started by the
// first load and used by all views. It fetches a bundle, or reads the response
// a listener of the element's `fetch` event gave, and posts its sections. The
// style sections and the main-thread scripts are asked for as the bytes the
// bundle has, which the engine decodes; the page configuration comes decoded
// and goes on as JSON text. The background scripts come as a blob URL each,
// which whoever loads the bundle revokes; a load that fails revokes them here.
// Nothing is given on before the worker's `done`, so a bundle
// that breaks in a later section gives nothing.
//
// The worker names a load by its URL alone, so one load of a URL runs at a
// time and the next waits for its end. The `fetch` event of a load that waits
// has been fired: a listener hears every view at once. Nothing is kept of a
// bundle after its load.
//
// The worker needs web-core's WebAssembly module only to turn styles into
// browser CSS, which no load here asks for, so it is never sent `init`.
//
// A Lynx XML card may name scripts and style sheets by URL, or have several
// scripts of one thread, which run in order. Neither is supported yet, and the
// load of such a card fails with an error that says so.
//
// `scripts/build-programs.ts` writes this module to `dist/` with web-core's
// part in it, so that a browser loads `dist/` as it is.

import {
  dispatchFetchEvent,
  templateAcceptHeader,
  TemplateSectionLabel,
  transferResponse,
} from '@lynx-js/web-core/decode-worker/client';
import type {
  LoadTemplateMessage,
  MainMessage,
  SectionMessage,
  TransferableResponse,
} from '@lynx-js/web-core/decode-worker/client';
import type { BundleSections, LoadedBundle, Transferring } from './protocol.ts';

const RAW_SECTIONS = [
  TemplateSectionLabel.StyleInfo,
  TemplateSectionLabel.CustomSectionsStyleInfo,
  TemplateSectionLabel.LepusCode,
] as const;

type Raw = (typeof RAW_SECTIONS)[number];

interface Load {
  bundle: LoadedBundle;
  resolve: (bundle: LoadedBundle) => void;
  reject: (error: Error) => void;
}

/** The loads the worker has been posted, by URL. */
const loads = new Map<string, Load>();
/** The end of the last load of a URL that has not ended. */
const ends = new Map<string, Promise<void>>();
let started: Promise<Worker> | undefined;

const UNSUPPORTED_RESOURCES =
  'this card names a script or style sheet by URL, or has several scripts of one thread, which web-core-wasm does not support yet';

function hold(bundle: LoadedBundle, message: SectionMessage<Raw>): void {
  const { sections } = bundle;
  switch (message.label) {
    case TemplateSectionLabel.Configurations:
      sections.config = JSON.stringify(message.data);
      return;
    case TemplateSectionLabel.StyleInfo:
      sections.styleInfo = message.data;
      return;
    case TemplateSectionLabel.CustomSectionsStyleInfo:
      sections.customSectionsStyleInfo = message.data;
      return;
    case TemplateSectionLabel.LepusCode:
      sections.lepusCode = message.data;
      return;
    case TemplateSectionLabel.Manifest:
      bundle.manifest = message.data;
      return;
    case TemplateSectionLabel.CustomSections:
      // An object comes only of a JSON artifact, which the worker refuses here.
      sections.customSections = new Uint8Array(message.data as ArrayBuffer);
      return;
  }
}

function revokeScripts({ manifest }: LoadedBundle): void {
  for (const url of Object.values(manifest)) URL.revokeObjectURL(url);
}

function fail({ bundle, reject }: Load, error: Error): void {
  revokeScripts(bundle);
  reject(error);
}

function finish(load: Load): void {
  const { config } = load.bundle.sections;
  const { lynxXMLResources } = JSON.parse(config ?? '{}') as {
    lynxXMLResources?: string;
  };
  if (lynxXMLResources === undefined) load.resolve(load.bundle);
  else fail(load, new Error(UNSUPPORTED_RESOURCES));
}

function startWorker(): Promise<Worker> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(
      new URL('../decode-worker/index.js', import.meta.url),
      { type: 'module', name: 'lynx-decode' },
    );
    worker.addEventListener(
      'message',
      ({ data }: MessageEvent<MainMessage<Raw>>) => {
        if (data.type === 'ready') {
          resolve(worker);
          return;
        }
        if (data.type === 'heartbreak') {
          worker.postMessage(data);
          return;
        }
        const load = loads.get(data.url);
        if (load === undefined) return;
        if (data.type === 'section') {
          hold(load.bundle, data);
          return;
        }
        loads.delete(data.url);
        if (data.type === 'done') finish(load);
        else fail(load, new Error(data.error));
      },
    );
    worker.addEventListener('error', (event) => {
      worker.terminate();
      started = undefined;
      const error = new Error(
        event.message || 'the decode worker failed to load',
      );
      reject(error);
      for (const load of loads.values()) fail(load, error);
      loads.clear();
    });
  });
}

/** The document's decode worker once it is ready; one that failed is started again. */
function decodeWorker(): Promise<Worker> {
  if (started === undefined) {
    const starting = startWorker();
    started = starting;
    starting.catch(() => {
      if (started === starting) started = undefined;
    });
  }
  return started;
}

/** Runs `load` when the loads of `url` before it have ended. */
function inTurn<T>(url: string, load: () => Promise<T>): Promise<T> {
  const result = (ends.get(url) ?? Promise.resolve()).then(load);
  const ended = (): void => {
    if (ends.get(url) === end) ends.delete(url);
  };
  const end = result.then(ended, ended);
  ends.set(url, end);
  return result;
}

async function loadInWorker(
  url: string,
  answered: TransferableResponse | undefined,
): Promise<LoadedBundle> {
  const worker = await decodeWorker();
  return new Promise((resolve, reject) => {
    const message: LoadTemplateMessage = {
      type: 'load',
      url,
      fetchUrl: url,
      transformVW: false,
      transformVH: false,
      transformREM: false,
      transformSP: false,
      rawSections: RAW_SECTIONS,
      ...(answered && { response: answered.response }),
    };
    // Throws when the body was transferred before, such as one `Response` given to two events.
    worker.postMessage(message, answered?.transfer ?? []);
    loads.set(url, {
      bundle: { sections: {}, manifest: {} },
      resolve,
      reject,
    });
  });
}

/** The bundle at the absolute `url`, through the `fetch` event of `host` or the worker's `fetch`. */
export async function loadBundle(
  host: EventTarget,
  url: string,
): Promise<LoadedBundle> {
  const request = new Request(url, {
    headers: { Accept: templateAcceptHeader },
  });
  const [answered] = await Promise.all([
    dispatchFetchEvent(host, request),
    decodeWorker(),
  ]);
  return inTurn(url, () => loadInWorker(url, answered));
}

/**
 * The sections of the bundle that `bytes` are, as one from the absolute `url`:
 * nothing is fetched and no `fetch` event dispatched. Its background scripts
 * are not kept.
 */
export async function decodeBundle(
  url: string,
  bytes: Uint8Array<ArrayBuffer>,
): Promise<BundleSections> {
  const bundle = await inTurn(
    url,
    () => loadInWorker(url, transferResponse(new Response(bytes))),
  );
  revokeScripts(bundle);
  return bundle.sections;
}

/**
 * What the listeners of the `fetch` event of `host` give for the absolute
 * `url` a background script loads, as web-core's handler answers it: nothing
 * when none responds.
 */
export async function viewFetchEvent(
  host: EventTarget,
  url: string,
): Promise<Transferring> {
  try {
    const answer = dispatchFetchEvent(host, new Request(url));
    if (answer === undefined) return { data: undefined };
    const { response, transfer } = await answer;
    return { data: { response }, transfer };
  } catch (error) {
    return { data: { error: (error as Error).message } };
  }
}
