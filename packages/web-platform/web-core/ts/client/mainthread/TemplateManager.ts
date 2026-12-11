/*
 * Copyright 2025 The Lynx Authors. All rights reserved.
 * Licensed under the Apache License Version 2.0 that can be found in the
 * LICENSE file in the root directory of this source tree.
 */

import { TemplateSectionLabel, templateAcceptHeader } from '../../constants.js';
import type { LynxViewInstance } from './LynxViewInstance.js';
import { dispatchFetchEvent } from './LynxFetchEvent.js';
import type {
  MainMessage,
  LoadTemplateMessage,
  SectionMessage,
  InitMessage,
} from '../decodeWorker/types.js';
import type { PageConfig, DecodedTemplate } from '../../types/index.js';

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
  instance: Promise<LynxViewInstance>;
  queue: Promise<void>;
  pendingSections: Set<SectionMessage>;
  scriptsStarted: boolean;
  resolve: (bundle: DecodedTemplate) => void;
  reject: (reason: unknown) => void;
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
      return Promise.resolve(cached).then(async bundle => {
        const config = (bundle?.config || {}) as PageConfig;
        const lynxViewInstance = await lynxViewInstancePromise;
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
        if (bundle.lepusCode) {
          await lynxViewInstance.onMTSScriptsLoaded(
            url,
            config.isLazy === 'true',
            bundle,
          );
        }
        if (bundle.backgroundCode) {
          await lynxViewInstance.onBTSScriptsLoaded(
            url,
            config.isExternalBundle === 'true',
            bundle,
          );
        }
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
        instance: lynxViewInstancePromise,
        queue: Promise.resolve(),
        pendingSections: new Set(),
        scriptsStarted: false,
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
      return promise;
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
    const { url, instance } = load;
    const fetchUrl = new URL(url, location.href).href;
    load.bundle.sourceURL = fetchUrl;
    const currentTime = performance.now() + performance.timeOrigin;
    void instance.then((instance) => {
      instance.backgroundThread.markTiming(
        'fetch_start',
        undefined,
        currentTime,
      );
    }).catch(error => this.#fail(load, error));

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

  #fail(load: BundleLoad, error: unknown) {
    if (!this.#loads.delete(load.decodeKey)) return;
    console.error('Error decoding bundle ' + load.url + ':', error);
    for (const section of load.pendingSections) {
      this.#disposeScriptSection(section);
    }
    load.pendingSections.clear();
    this.#removeBundle(load.key);
    this.#loadingPromises.delete(load.key);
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

  async #startScripts(load: BundleLoad, complete = false) {
    const { bundle, url } = load;
    if (load.scriptsStarted || !this.#loads.has(load.decodeKey)) return;
    if (
      !complete && (
        !bundle.config || !bundle.styleSheet || !bundle.customSections
        || !bundle.lepusCode || !bundle.backgroundCode
      )
    ) return;
    load.scriptsStarted = true;
    const instance = await load.instance;
    if (!this.#loads.has(load.decodeKey)) return;
    instance.backgroundThread.markTiming('load_template_start');
    if (bundle.lepusCode) {
      await instance.onMTSScriptsLoaded(
        url,
        bundle.config?.isLazy === 'true',
        bundle,
      );
    }
    if (bundle.backgroundCode && this.#loads.has(load.decodeKey)) {
      await instance.onBTSScriptsLoaded(
        url,
        bundle.config?.isExternalBundle === 'true',
        bundle,
      );
    }
  }

  async #completeBundle(load: BundleLoad) {
    const instance = await load.instance;
    if (!this.#loads.has(load.decodeKey)) return;
    if (
      instance.templateUrl === load.url
      && load.bundle.config?.isLazy !== 'true'
      && load.bundle.config?.isExternalBundle !== 'true'
    ) {
      instance.backgroundThread.markTiming('decode_end');
      instance.backgroundThread.flushTimingInfo();
    }
    await this.#startScripts(load, true);
    if (!this.#loads.delete(load.decodeKey)) return;
    this.#bundles.set(load.key, load.bundle);
    this.#loadingBundles.delete(load.key);
    this.#loadingPromises.delete(load.key);
    load.resolve(load.bundle);
  }

  async #handleSection(msg: SectionMessage, load: BundleLoad) {
    try {
      const [instance, StyleSheetResource] = await Promise.all([
        load.instance,
        wasm.then(wasm => wasm.wasmInstance.StyleSheetResource),
      ]);
      if (!this.#loads.has(load.decodeKey)) {
        return;
      }
      load.pendingSections.delete(msg);
      const { label, data, url } = msg;
      const { bundle } = load;
      switch (label) {
        case TemplateSectionLabel.Configurations:
          bundle.config = data;
          if (
            instance.templateUrl === url
            && data.isLazy !== 'true' && data.isExternalBundle !== 'true'
          ) {
            instance.template = bundle;
            instance.backgroundThread.markTiming('decode_start');
          }
          instance.onPageConfigReady(data);
          break;
        case TemplateSectionLabel.StyleInfo:
          bundle.styleSheet = new StyleSheetResource(
            new Uint8Array(data as ArrayBuffer),
            document,
          );
          instance.onStyleInfoReady(url, bundle);
          break;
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
      await this.#startScripts(load);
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
