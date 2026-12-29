/*
 * Copyright 2025 The Lynx Authors. All rights reserved.
 * Licensed under the Apache License Version 2.0 that can be found in the
 * LICENSE file in the root directory of this source tree.
 */

import { TemplateSectionLabel, templateAcceptHeader } from '../../constants.js';
import type { LynxViewInstance } from './LynxViewInstance.js';
import { toInterceptedUrl } from '../transferredResponse.js';
import { dispatchFetchEvent } from './LynxFetchEvent.js';
import type {
  MainMessage,
  LoadTemplateMessage,
  MarkupStylesMessage,
  MarkupSourceMessage,
  SectionMessage,
  InitMessage,
} from '../decodeWorker/types.js';
import type { PageConfig, DecodedTemplate } from '../../types/index.js';
import type {
  DecodedStyleSheet,
  StyleSheetResource,
} from '../../../binary/client/client.js';

const wasm = import(
  /* webpackMode: "eager" */
  /* webpackChunkName: "wasm-initializer" */
  /* webpackFetchPriority: "high" */
  /* webpackPrefetch: true */
  /* webpackPreload: true */
  '../wasm.js'
);

export class TemplateManager {
  readonly #bundles: Map<string, DecodedTemplate> = new Map();
  readonly #loadingBundles: Map<string, DecodedTemplate> = new Map();
  readonly #loadingPromises: Map<string, Promise<void>> = new Map();
  readonly #lynxViewInstancesMap: Map<
    string,
    Promise<LynxViewInstance>
  > = new Map();
  readonly #pendingResolves: Map<
    string,
    { resolve: () => void; reject: (reason?: any) => void }
  > = new Map();

  #worker: Worker | null = null;
  #workerReadyPromise: Promise<void> | null = null;
  #resolveWorkerReady: (() => void) | null = null;
  /**
   * Set before the worker receives the Wasm module. The worker needs that
   * module to decode a `StyleInfo` section, so this is set whenever one arrives.
   */
  #StyleSheetResource: typeof StyleSheetResource | undefined;

  constructor() {
    this.#ensureWorker();
  }

  /**
   * Loads and decodes the bundle at `url`, or reuses the one already loaded.
   *
   * @param fetchEventTarget the `<lynx-view>` that loads the bundle. Its
   * `fetch` event is fired before the bundle is fetched.
   */
  public fetchBundle(
    url: string,
    lynxViewInstancePromise: Promise<LynxViewInstance>,
    fetchEventTarget: EventTarget,
    transformVW: boolean,
    transformVH: boolean,
    transformREM: boolean,
    transformSP: boolean,
    overrideConfig?: Record<string, string>,
  ): Promise<void> {
    if (this.#bundles.has(url)) {
      return (async () => {
        const bundle = this.#bundles.get(url);
        const config = (bundle?.config || {}) as PageConfig;
        const lynxViewInstance = await lynxViewInstancePromise;
        lynxViewInstance.backgroundThread.markTiming('decode_start');
        lynxViewInstance.onPageConfigReady(config);
        lynxViewInstance.onStyleInfoReady(url);
        lynxViewInstance.onMTSScriptsLoaded(url, config.isLazy === 'true');
        lynxViewInstance.onBTSScriptsLoaded(url);
      })();
    } else if (this.#loadingPromises.has(url)) {
      return this.#loadingPromises.get(url)!.then(async () => {
        const bundle = this.#bundles.get(url);
        const config = (bundle?.config || {}) as PageConfig;
        const lynxViewInstance = await lynxViewInstancePromise;
        lynxViewInstance.backgroundThread.markTiming('decode_start');
        lynxViewInstance.onPageConfigReady(config);
        lynxViewInstance.onStyleInfoReady(url);
        lynxViewInstance.onMTSScriptsLoaded(url, config.isLazy === 'true');
        lynxViewInstance.onBTSScriptsLoaded(url);
      });
    } else {
      this.createBundle(url);
      const promise = this.#load(
        url,
        lynxViewInstancePromise,
        fetchEventTarget,
        transformVW,
        transformVH,
        transformREM,
        transformSP,
        overrideConfig,
      );
      this.#loadingPromises.set(url, promise);
      return promise;
    }
  }

  async #load(
    url: string,
    lynxViewInstancePromise: Promise<LynxViewInstance>,
    fetchEventTarget: EventTarget,
    transformVW: boolean,
    transformVH: boolean,
    transformREM: boolean,
    transformSP: boolean,
    overrideConfig?: Partial<PageConfig>,
  ): Promise<void> {
    const currentTime = performance.now() + performance.timeOrigin;
    lynxViewInstancePromise.then((instance) => {
      instance.backgroundThread.markTiming(
        'fetch_start',
        undefined,
        currentTime,
      );
    });
    this.#lynxViewInstancesMap.set(url, lynxViewInstancePromise);

    const fetchUrl = (new URL(url, location.href)).toString();
    // The event is fired here rather than from the decode worker, so that an
    // unanswered event costs no round trip. An answered one only hands the
    // response body over; the worker still reads and decodes it.
    let respondedResponse: ReturnType<typeof dispatchFetchEvent>;
    try {
      respondedResponse = dispatchFetchEvent(
        fetchEventTarget,
        new Request(fetchUrl, {
          headers: { 'Accept': templateAcceptHeader },
        }),
      );
    } catch (error) {
      // Such as a url with credentials, which `fetch()` rejects as well. Fail
      // after the first `await`, once `fetchBundle` has recorded this load.
      respondedResponse = Promise.reject(error);
    }
    try {
      const [, transferable] = await Promise.all([
        this.#ensureWorker(),
        respondedResponse,
      ]);
      const msg: LoadTemplateMessage = {
        type: 'load',
        url,
        fetchUrl,
        transformVW,
        transformVH,
        transformREM,
        transformSP,
        overrideConfig,
        response: transferable?.response,
      };
      // Throws a `DataCloneError` when the body was already transferred, such
      // as one `Response` given to the events of two urls.
      this.#worker!.postMessage(msg, transferable?.transfer ?? []);
    } catch (error) {
      this.#fail(url, error as Error);
      throw error;
    }
    return new Promise<void>((resolve, reject) => {
      this.#pendingResolves.set(url, { resolve, reject });
    });
  }

  // Unlike the template, markup resources belong to the requesting view.
  // A cached template may be reused with different fetch listeners.
  #requestMarkup<T>(
    request: MarkupSourceMessage | MarkupStylesMessage,
    transfer: Transferable[] = [],
    signal?: AbortSignal,
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted();
      const { port1, port2 } = new MessageChannel();
      const abort = () => {
        port1.postMessage('abort');
        port1.close();
        reject(signal!.reason);
      };
      port1.onmessage = ({ data }: MessageEvent<T | string>) => {
        signal?.removeEventListener('abort', abort);
        port1.close();
        if (typeof data === 'string') reject(new Error(data));
        else resolve(data);
      };
      this.#worker!.postMessage(request, [port2, ...transfer]);
      signal?.addEventListener('abort', abort, { once: true });
    });
  }

  async fetchMarkupSource(
    target: EventTarget,
    src: string,
    signal: AbortSignal,
  ) {
    const intercepted = toInterceptedUrl(src)
      ? await dispatchFetchEvent(target, new Request(src, { signal }))
      : undefined;
    return this.#requestMarkup<Blob>(
      { type: 'markupSource', src, response: intercepted?.response },
      intercepted?.transfer,
      signal,
    );
  }

  decodeMarkupStyles(
    sources: MarkupStylesMessage['sources'],
    enableCSSSelector: boolean,
    transforms: MarkupStylesMessage['transforms'],
    entryName?: string,
  ) {
    return this.#requestMarkup<DecodedStyleSheet>({
      type: 'markupStyles',
      sources,
      entryName,
      enableCSSSelector,
      transforms,
    });
  }

  async compileMarkupStyles(
    sources: MarkupStylesMessage['sources'],
    enableCSSSelector: boolean,
    transforms: MarkupStylesMessage['transforms'],
  ) {
    const sheet = await this.decodeMarkupStyles(
      sources,
      enableCSSSelector,
      transforms,
    );
    const { wasmInstance } = await wasm;
    return wasmInstance.StyleSheetResource.fromDecodedStyleSheet(
      sheet.styleContent,
      sheet.fontFaceContent,
      sheet.cssOgMap,
      document,
    );
  }

  #fail(url: string, error: Error) {
    console.error(`Error decoding bundle ${url}:`, error.message);
    this.#cleanup(url);
    this.#removeBundle(url);
    this.#rejectPromise(url, error);
    this.#loadingPromises.delete(url);
  }

  #resolvePromise(url: string) {
    const promise = this.#pendingResolves.get(url);
    if (promise) {
      promise.resolve();
      this.#pendingResolves.delete(url);
    }
  }

  #rejectPromise(url: string, reason?: any) {
    const promise = this.#pendingResolves.get(url);
    if (promise) {
      promise.reject(reason);
      this.#pendingResolves.delete(url);
    }
  }

  #ensureWorker(): Promise<void> | void {
    if (!this.#worker) {
      this.#workerReadyPromise = new Promise((resolve) => {
        this.#resolveWorkerReady = resolve;
      });
      this.#worker = new Worker(
        new URL(
          /* webpackFetchPriority: "high" */
          /* webpackChunkName: "web-core-template-loader-thread" */
          /* webpackPrefetch: true */
          /* webpackPreload: true */
          '../decodeWorker/decode.worker.js',
          import.meta.url,
        ),
        { type: 'module' },
      );
      this.#worker.onmessage = this.#handleMessage.bind(this);
      this.#workerReadyPromise.then(() => {
        wasm.then(({ wasmModule, wasmInstance }) => {
          this.#StyleSheetResource = wasmInstance.StyleSheetResource;
          this.#worker!.postMessage({
            type: 'init',
            wasmModule,
          } as InitMessage);
        });
      });
      return this.#workerReadyPromise;
    } else if (this.#workerReadyPromise) {
      return this.#workerReadyPromise;
    }
  }

  #handleMessage(event: MessageEvent<MainMessage>) {
    const msg = event.data;
    if (msg.type === 'ready') {
      if (this.#resolveWorkerReady) {
        this.#resolveWorkerReady();
        this.#resolveWorkerReady = null;
        this.#workerReadyPromise = null;
      }
      return;
    }
    if (msg.type === 'heartbreak') {
      this.#worker?.postMessage({ type: 'heartbreak' });
      return;
    }
    const { url } = msg;
    const lynxViewInstancePromise = this.#lynxViewInstancesMap.get(url);
    if (!lynxViewInstancePromise) return;

    switch (msg.type) {
      case 'section':
        this.#handleSection(msg, lynxViewInstancePromise);
        break;
      case 'error':
        this.#fail(url, new Error(msg.error));
        break;
      case 'done':
        this.#cleanup(url);
        const bundle = this.#loadingBundles.get(url);
        if (bundle) {
          this.#bundles.set(url, bundle);
          this.#loadingBundles.delete(url);
        }
        this.#resolvePromise(url);
        this.#loadingPromises.delete(url);
        /* TODO: The promise resolution is deferred inside .then() without error handling.
         *
         */
        lynxViewInstancePromise.then((instance) => {
          instance.backgroundThread.markTiming('decode_end');
          instance.backgroundThread.markTiming('load_template_start');
        });
        break;
    }
  }

  async #handleSection(
    msg: SectionMessage,
    instancePromise: Promise<LynxViewInstance>,
  ) {
    // The record is shared by all views of the url, so it is filled before
    // waiting for the view of this load: `done` or `error` may arrive first.
    this.#storeSection(msg);
    const instance = await instancePromise;
    const { label, data, url, config } = msg;
    switch (label) {
      case TemplateSectionLabel.Configurations: {
        instance.backgroundThread.markTiming('decode_start');
        instance.onPageConfigReady(data);
        break;
      }
      case TemplateSectionLabel.StyleInfo: {
        instance.onStyleInfoReady(url);
        break;
      }
      case TemplateSectionLabel.LepusCode: {
        instance.onMTSScriptsLoaded(url, config!['isLazy'] === 'true');
        break;
      }
      case TemplateSectionLabel.CustomSections: {
        break;
      }
      case TemplateSectionLabel.Manifest: {
        instance.onBTSScriptsLoaded(url);
        break;
      }
      default:
        throw new Error(`Unknown section label: ${label}`);
    }
  }

  /**
   * Stores a section in the record of the load that is in progress for its url.
   * It must stay synchronous, so that the record is complete when the `done`
   * message is handled, and holds everything `#fail` has to release.
   */
  #storeSection({ label, data, url }: SectionMessage) {
    const bundle = this.#loadingBundles.get(url);
    if (!bundle) return;
    switch (label) {
      case TemplateSectionLabel.Configurations:
        bundle.config = data as PageConfig;
        break;
      case TemplateSectionLabel.StyleInfo: {
        const styleSheet = data as DecodedStyleSheet;
        bundle.styleSheet = this.#StyleSheetResource!.fromDecodedStyleSheet(
          styleSheet.styleContent,
          styleSheet.fontFaceContent,
          styleSheet.cssOgMap,
          document,
        );
        break;
      }
      case TemplateSectionLabel.LepusCode:
        bundle.lepusCode = data as Record<string, string>;
        break;
      case TemplateSectionLabel.CustomSections:
        bundle.customSections = data as Record<string, any>;
        break;
      case TemplateSectionLabel.Manifest:
        bundle.backgroundCode = data as Record<string, string>;
        break;
    }
  }

  #cleanup(url: string) {
    this.#lynxViewInstancesMap.delete(url);
  }

  createBundle(url: string) {
    if (this.#bundles.has(url)) {
      const bundle = this.#bundles.get(url);
      if (bundle) {
        if (bundle.lepusCode) {
          for (const blobUrl of Object.values(bundle.lepusCode)) {
            URL.revokeObjectURL(blobUrl);
          }
        }
        if (bundle.backgroundCode) {
          for (const blobUrl of Object.values(bundle.backgroundCode)) {
            URL.revokeObjectURL(blobUrl);
          }
        }
        if (bundle.styleSheet) {
          bundle.styleSheet.free();
        }
      }
      this.#bundles.delete(url);
    }
    if (this.#loadingBundles.has(url)) {
      const bundle = this.#loadingBundles.get(url);
      if (bundle) {
        if (bundle.lepusCode) {
          for (const blobUrl of Object.values(bundle.lepusCode)) {
            URL.revokeObjectURL(blobUrl);
          }
        }
        if (bundle.backgroundCode) {
          for (const blobUrl of Object.values(bundle.backgroundCode)) {
            URL.revokeObjectURL(blobUrl);
          }
        }
        if (bundle.styleSheet) {
          bundle.styleSheet.free();
        }
      }
      this.#loadingBundles.delete(url);
    }
    this.#loadingBundles.set(url, {});
  }

  #removeBundle(url: string) {
    this.createBundle(url); // This actually clears it in current logic
    this.#loadingBundles.delete(url);
  }

  public getBundle(url: string): DecodedTemplate | undefined {
    return this.#bundles.get(url) || this.#loadingBundles.get(url);
  }

  public getStyleSheet(url: string): any {
    return this.getBundle(url)?.styleSheet;
  }
}

export const templateManager = new TemplateManager();
