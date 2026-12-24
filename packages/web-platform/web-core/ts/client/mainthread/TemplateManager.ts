/*
 * Copyright 2025 The Lynx Authors. All rights reserved.
 * Licensed under the Apache License Version 2.0 that can be found in the
 * LICENSE file in the root directory of this source tree.
 */

import {
  DECODE_FAILED_TIMING_KEY,
  TemplateSectionLabel,
  templateAcceptHeader,
} from '../../constants.js';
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
import type { DecodedStyleSheet } from '../../../binary/client/client.js';

const wasm = import(
  /* webpackMode: "eager" */
  /* webpackChunkName: "wasm-initializer" */
  /* webpackFetchPriority: "high" */
  /* webpackPrefetch: true */
  /* webpackPreload: true */
  '../wasm.js'
);

interface BundleLoad {
  key: string;
  decodeKey: string;
  url: string;
  bundle: DecodedTemplate;
  installation: BundleInstallation;
  queue: Promise<void>;
  pendingSections: Set<SectionMessage>;
  resolve: (bundle: DecodedTemplate) => void;
  reject: (reason: unknown) => void;
}

interface BundleInstallation {
  promise: Promise<DecodedTemplate>;
  fetchStarted: (timestamp: number) => void;
  sectionDecoded: (label: SectionMessage['label'], timestamp: number) => void;
  completed: (timestamp: number) => void;
  failed: (error: unknown) => void;
}

async function installScripts(
  instance: LynxViewInstance,
  url: string,
  bundle: DecodedTemplate,
  isActive: () => boolean = () => true,
): Promise<void> {
  const mainScripts = bundle.lepusCode && instance.onMTSScriptsLoaded(
    url,
    bundle.config?.isLazy === 'true',
    bundle,
  );
  // External Lynx XML main scripts may wait for work that background scripts
  // start. Other cards start the background only after the main script ran.
  if (!bundle.config?.lynxXMLResources) await mainScripts;
  await Promise.all([
    mainScripts,
    bundle.backgroundCode && isActive() && instance.onBTSScriptsLoaded(
      url,
      bundle.config?.isExternalBundle === 'true',
      bundle,
    ),
  ]);
}

export class TemplateManager {
  readonly #bundles: Map<string, DecodedTemplate> = new Map();
  readonly #loadingBundles: Map<string, DecodedTemplate> = new Map();
  readonly #loadingPromises: Map<string, Promise<DecodedTemplate>> = new Map();
  readonly #loads = new Map<string, BundleLoad>();
  #nextDecodeKey = 0;

  #worker: Worker | null = null;
  #workerReadyPromise: Promise<void> | null = null;
  #resolveWorkerReady: (() => void) | null = null;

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
  ): Promise<DecodedTemplate> {
    const isLazy = overrideConfig?.['isLazy'];
    const isExternalBundle = overrideConfig?.['isExternalBundle'];
    // Decode modes and CSS transforms change executable wrappers or styles.
    // Other overrides belong to the first load of that decoding variant.
    const key = !transformVW && !transformVH && !transformREM && !transformSP
        && isLazy === undefined && isExternalBundle === undefined
      ? url
      : JSON.stringify([
        url,
        transformVW,
        transformVH,
        transformREM,
        transformSP,
        isLazy,
        isExternalBundle,
      ]);
    const cached = this.#bundles.get(key) ?? this.#loadingPromises.get(key);
    if (cached) {
      return Promise.all([cached, lynxViewInstancePromise]).then(async ([
        bundle,
        lynxViewInstance,
      ]) => {
        const config = (bundle?.config || {}) as PageConfig;
        const isCard = lynxViewInstance.templateUrl === url
          && config.isLazy !== 'true' && config.isExternalBundle !== 'true';
        if (isCard) {
          lynxViewInstance.template = bundle;
          lynxViewInstance.backgroundThread.markTiming('decode_start');
        }
        lynxViewInstance.onPageConfigReady(config);
        if (bundle.styleSheet) {
          lynxViewInstance.onStyleInfoReady(url, bundle);
        }
        if (isCard) {
          lynxViewInstance.backgroundThread.markTiming('decode_end');
        }
        await installScripts(lynxViewInstance, url, bundle);
        return bundle;
      });
    } else {
      this.createBundle(key);
      let resolve!: (bundle: DecodedTemplate) => void;
      let reject!: (reason: unknown) => void;
      const promise = new Promise<DecodedTemplate>((onResolve, onReject) => {
        resolve = onResolve;
        reject = onReject;
      });
      const load: BundleLoad = {
        key,
        decodeKey: String(this.#nextDecodeKey++),
        url,
        bundle: this.#loadingBundles.get(key)!,
        installation: this.#createStreamingInstallation(
          url,
          this.#loadingBundles.get(key)!,
          lynxViewInstancePromise,
        ),
        queue: Promise.resolve(),
        pendingSections: new Set(),
        resolve,
        reject,
      };
      this.#loads.set(load.decodeKey, load);
      this.#loadingPromises.set(key, promise);
      void this.#load(
        load,
        fetchEventTarget,
        transformVW,
        transformVH,
        transformREM,
        transformSP,
        overrideConfig,
      ).catch(error => this.#fail(load, error));
      // Shared decoding succeeds independently of this view's installation.
      // The caller still waits for both, and receives its own view's errors.
      return Promise.all([promise, load.installation.promise]).then(
        ([bundle]) => bundle,
      );
    }
  }

  async #load(
    load: BundleLoad,
    fetchEventTarget: EventTarget,
    transformVW: boolean,
    transformVH: boolean,
    transformREM: boolean,
    transformSP: boolean,
    overrideConfig?: Partial<PageConfig>,
  ): Promise<void> {
    const { url } = load;
    const fetchUrl = new URL(url, location.href).href;
    load.bundle.sourceURL = fetchUrl;
    const currentTime = performance.now() + performance.timeOrigin;
    load.installation.fetchStarted(currentTime);

    // The event is fired here rather than from the decode worker, so that an
    // unanswered event costs no round trip. An answered one only hands the
    // response body over; the worker still reads and decodes it.
    const respondedResponse = dispatchFetchEvent(
      fetchEventTarget,
      new Request(fetchUrl, {
        headers: { 'Accept': templateAcceptHeader },
      }),
    );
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
      decodeKey: load.decodeKey,
    };
    this.#worker!.postMessage(msg, transferable?.transfer ?? []);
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

  #fail(load: BundleLoad, error: unknown) {
    if (!this.#loads.delete(load.decodeKey)) return;
    console.error(
      'Error decoding bundle ' + load.url + ':',
      error instanceof Error ? error.message : error,
    );
    for (const section of load.pendingSections) {
      this.#disposeScriptSection(section);
    }
    load.pendingSections.clear();
    this.#removeBundle(load.key);
    this.#loadingPromises.delete(load.key);
    load.installation.failed(error);
    load.reject(error);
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
        wasm.then(({ wasmModule }) => {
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
    const load = msg.decodeKey === undefined
      ? undefined
      : this.#loads.get(msg.decodeKey);
    if (!load) {
      if (msg.type === 'section') this.#disposeScriptSection(msg);
      return;
    }
    if (msg.type === 'error') {
      this.#fail(load, new Error(msg.error));
      return;
    }
    if (msg.type === 'section') load.pendingSections.add(msg);
    load.queue = load.queue.then(async () => {
      if (msg.type === 'section') {
        await this.#handleSection(msg, load);
      } else {
        await this.#completeBundle(load);
      }
    }).catch(error => {
      this.#fail(load, error);
    });
  }

  #createStreamingInstallation(
    url: string,
    bundle: DecodedTemplate,
    instancePromise: Promise<LynxViewInstance>,
  ): BundleInstallation {
    let resolve!: (bundle: DecodedTemplate) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<DecodedTemplate>((onResolve, onReject) => {
      resolve = onResolve;
      reject = onReject;
    });
    let failed = false;
    let scriptsStarted = false;
    let configInstalled = false;
    let styleInstalled = false;
    let queue = Promise.resolve();
    let timingQueue = Promise.resolve();
    let awaitsDecodeEnd = false;
    const fail = (error: unknown) => {
      if (failed) return;
      failed = true;
      reject(error);
      timingQueue = timingQueue.then(async () => {
        if (!awaitsDecodeEnd) return;
        const { backgroundThread } = await instancePromise;
        backgroundThread.markTiming(DECODE_FAILED_TIMING_KEY);
        backgroundThread.flushTimingInfo();
      });
    };
    // A view may fail to initialize while decoding is still in progress.
    // Its rejection belongs to this caller, not the shared resource.
    void instancePromise.catch(fail);
    const isCard = (instance: LynxViewInstance) =>
      instance.templateUrl === url
      && bundle.config?.isLazy !== 'true'
      && bundle.config?.isExternalBundle !== 'true';
    const enqueue = (
      action: (instance: LynxViewInstance) => void | Promise<void>,
    ) => {
      queue = queue.then(async () => {
        const instance = await instancePromise;
        if (!failed) await action(instance);
      }).catch(fail);
    };
    const markTiming = (
      name: 'fetch_start' | 'decode_start' | 'decode_end',
      timestamp: number,
    ) => {
      // Timing follows resource progress, even while a view is waiting for
      // script registration. Capture the actual decode time before waiting
      // for view initialization, and preserve mark order for late views.
      timingQueue = timingQueue.then(async () => {
        const instance = await instancePromise;
        if (failed || (name !== 'fetch_start' && !isCard(instance))) return;
        instance.backgroundThread.markTiming(name, undefined, timestamp);
        if (name === 'decode_start') awaitsDecodeEnd = true;
        if (name === 'decode_end') {
          awaitsDecodeEnd = false;
          instance.backgroundThread.flushTimingInfo();
        }
      }).catch(fail);
    };
    const startScripts = async (
      instance: LynxViewInstance,
      complete = false,
    ) => {
      if (scriptsStarted || failed) return;
      if (
        !complete && (
          !configInstalled || !styleInstalled || !bundle.customSections
          || !bundle.lepusCode || !bundle.backgroundCode
        )
      ) return;
      scriptsStarted = true;
      instance.backgroundThread.markTiming('load_template_start');
      await installScripts(instance, url, bundle, () => !failed);
    };
    return {
      promise,
      failed: fail,
      fetchStarted: timestamp => markTiming('fetch_start', timestamp),
      sectionDecoded: (label, timestamp) => {
        if (label === TemplateSectionLabel.Configurations) {
          markTiming('decode_start', timestamp);
        }
        enqueue(async instance => {
          if (label === TemplateSectionLabel.Configurations) {
            if (isCard(instance)) instance.template = bundle;
            instance.onPageConfigReady(bundle.config!);
            configInstalled = true;
          } else if (label === TemplateSectionLabel.StyleInfo) {
            instance.onStyleInfoReady(url, bundle);
            styleInstalled = true;
          }
          await startScripts(instance);
        });
      },
      completed: timestamp => {
        markTiming('decode_end', timestamp);
        enqueue(async instance => {
          await startScripts(instance, true);
          await timingQueue;
          if (!failed) resolve(bundle);
        });
      },
    };
  }

  #completeBundle(load: BundleLoad) {
    if (!this.#loads.delete(load.decodeKey)) return;
    this.#bundles.set(load.key, load.bundle);
    this.#loadingBundles.delete(load.key);
    this.#loadingPromises.delete(load.key);
    load.installation.completed(performance.now() + performance.timeOrigin);
    load.resolve(load.bundle);
  }

  async #handleSection(msg: SectionMessage, load: BundleLoad) {
    try {
      const { StyleSheetResource } = (await wasm).wasmInstance;
      if (!this.#loads.has(load.decodeKey)) {
        return;
      }
      load.pendingSections.delete(msg);
      const { label, data } = msg;
      const { bundle } = load;
      switch (label) {
        case TemplateSectionLabel.Configurations:
          bundle.config = data;
          break;
        case TemplateSectionLabel.StyleInfo: {
          const styleSheet = data as DecodedStyleSheet;
          bundle.styleSheet = StyleSheetResource.fromDecodedStyleSheet(
            styleSheet.styleContent,
            styleSheet.fontFaceContent,
            styleSheet.cssOgMap,
            document,
          );
          break;
        }
        case TemplateSectionLabel.LepusCode:
          bundle.lepusCode = data;
          break;
        case TemplateSectionLabel.CustomSections:
          bundle.customSections = data;
          break;
        case TemplateSectionLabel.Manifest:
          bundle.backgroundCode = data;
          break;
        default:
          throw new Error('Unknown section label: ' + label);
      }
      load.installation.sectionDecoded(
        label,
        performance.now() + performance.timeOrigin,
      );
    } catch (error) {
      this.#disposeScriptSection(msg);
      throw error;
    }
  }

  #disposeScriptSection({ label, data }: SectionMessage) {
    if (
      label === TemplateSectionLabel.LepusCode
      || label === TemplateSectionLabel.Manifest
    ) {
      for (const blobUrl of Object.values(data as Record<string, string>)) {
        URL.revokeObjectURL(blobUrl);
      }
    }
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
