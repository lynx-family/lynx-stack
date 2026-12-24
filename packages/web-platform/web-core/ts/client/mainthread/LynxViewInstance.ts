/*
 * Copyright 2025 The Lynx Authors. All rights reserved.
 * Licensed under the Apache License Version 2.0 that can be found in the
 * LICENSE file in the root directory of this source tree.
 */
import type {
  Cloneable,
  ExternalBundleResponse,
  FetchBundleOptions,
  InitI18nResources,
  InvokeUIMethodPAPI,
  JSRealm,
  MainThreadGlobalThis,
  NapiModulesMap,
  NativeModulesInitData,
  NativeModulesMap,
  PageConfig,
  DecodedTemplate,
} from '../../types/index.js';
import {
  EngineMessageEventType,
  loadUnknownElementEventName,
  systemInfoBase,
} from '../../constants.js';
import { getExecutionSourceURL } from '../executionSourceURL.js';
import { getCSSScopeEntry } from '../decodeWorker/getCSSScopeEntry.js';
import { createStyleSheetResourceFromBundle } from './hotUpdateStyleSheet.js';
import { BackgroundThread } from './Background.js';
import { LynxLocalContext } from '../LynxLocalContext.js';
import { BoundingClientRectService } from './BoundingClientRectService.js';
import { I18nManager } from './I18n.js';
import { IntersectionObserverService } from './IntersectionObserverService.js';
import { WASMJSBinding } from './elementAPIs/WASMJSBinding.js';
import { createInvokeUIMethod } from './elementAPIs/createInvokeUIMethod.js';
import { ExposureServices } from './ExposureServices.js';
import { createElementAPI } from './elementAPIs/createElementAPI.js';
import { createMainThreadGlobalAPIs } from './createMainThreadGlobalAPIs.js';
import {
  dispatchEngineEventWithFallback,
  disposeHostContexts,
  LynxEngineContextImpl,
} from './LynxEngineContext.js';
import { runMarkupResources } from './runMarkupResources.js';
import { templateManager } from './TemplateManager.js';
import { loadAllWebElements } from '../webElementsDynamicLoader.js';
// @ts-expect-error
import IN_SHADOW_CSS_MODERN from '../../../css/in_shadow.css?inline';
import type { LynxViewElement } from './LynxView.js';
import { requestIdleCallbackImpl } from './utils/requestIdleCallback.js';
loadAllWebElements().catch((e) => {
  console.error('[lynx-web] Failed to load web elements', e);
});

const IN_SHADOW_CSS = URL.createObjectURL(
  new Blob([IN_SHADOW_CSS_MODERN], { type: 'text/css' }),
);
const linkElement = document.createElement('link');
linkElement.rel = 'stylesheet';
linkElement.href = IN_SHADOW_CSS;
linkElement.type = 'text/css';
linkElement.fetchPriority = 'high';
linkElement.blocking = 'render';
const pixelRatio = window.devicePixelRatio;
const screenWidth = window.screen.availWidth * pixelRatio;
const screenHeight = window.screen.availHeight * pixelRatio;
export function createSystemInfo(
  browserConfig?: Record<string, any>,
): Record<string, any> {
  return Object.freeze({
    ...systemInfoBase,
    // some information only available on main thread, we should read and pass to worker
    pixelRatio,
    pixelWidth: screenWidth,
    pixelHeight: screenHeight,
    ...browserConfig,
  });
}

interface BundleInstallation {
  configKey: string;
  decoded: Promise<DecodedTemplate>;
  externalResponse?: Promise<ExternalBundleResponse>;
  componentExports?: Promise<unknown>;
}

export class LynxViewInstance implements AsyncDisposable {
  readonly mainThreadGlobalThis: MainThreadGlobalThis;
  readonly mtsWasmBinding: WASMJSBinding;
  readonly backgroundThread: BackgroundThread;
  readonly isProfiling: boolean;
  readonly nativeModulesInitData: NativeModulesInitData | undefined;
  readonly i18nManager: I18nManager;
  readonly exposureServices: ExposureServices;
  readonly intersectionObserverService: IntersectionObserverService;
  readonly webElementsLoadingPromises: Promise<void>[] = [];
  readonly engineContext: LynxEngineContextImpl = new LynxEngineContextImpl();
  readonly nativeContext = new LynxEngineContextImpl('NATIVECONTEXT');
  readonly coreContext = new LynxLocalContext('CoreContext');

  #lazyBundleLoadCache = new Map<string, Promise<unknown>>();
  #bundleInstallations = new Map<string, BundleInstallation>();
  #decodedBundles = new Map<string, DecodedTemplate>();
  template?: DecodedTemplate;
  #pageConfig?: PageConfig;
  private disposed = false;
  private markupController?: AbortController;
  #mtsScriptsExecuted = false;
  #initDataProcessorName?: string;
  #nativeModulesMap: NativeModulesMap;
  #napiModulesMap: NapiModulesMap;

  readonly boundingClientRectService: BoundingClientRectService;
  readonly invokeUIMethod: InvokeUIMethodPAPI;

  get lynxViewClientLeft(): number {
    return this.boundingClientRectService.getLynxViewRect().left;
  }

  get lynxViewClientTop(): number {
    return this.boundingClientRectService.getLynxViewRect().top;
  }

  lepusCodeUrls = new Map<string, Record<string, string>>();
  systemInfo: Record<string, any>;

  constructor(
    public readonly parentDom: LynxViewElement,
    public initData: Cloneable,
    public readonly globalprops: Cloneable,
    public readonly templateUrl: string,
    public readonly rootDom: ShadowRoot,
    public readonly mtsRealm: JSRealm,
    private isSSR: boolean,
    lynxGroupId: number | undefined,
    nativeModulesMap: NativeModulesMap = {},
    napiModulesMap: NapiModulesMap = {},
    initI18nResources?: InitI18nResources,
    private readonly transformVW: boolean = false,
    private readonly transformVH: boolean = false,
    private readonly transformREM: boolean = false,
    private readonly transformSP: boolean = false,
    browserConfig?: Record<string, any>,
  ) {
    this.isProfiling = parentDom.isProfiling;
    this.nativeModulesInitData = parentDom.nativeModulesInitData;
    this.systemInfo = createSystemInfo(browserConfig);
    if (!isSSR) {
      this.rootDom.append(linkElement.cloneNode(false));
    }
    this.#nativeModulesMap = nativeModulesMap;
    this.#napiModulesMap = napiModulesMap;
    this.mainThreadGlobalThis = mtsRealm.globalWindow as
      & typeof globalThis
      & MainThreadGlobalThis;

    this.boundingClientRectService = new BoundingClientRectService(parentDom);
    this.invokeUIMethod = createInvokeUIMethod(this.boundingClientRectService);
    this.backgroundThread = new BackgroundThread(
      lynxGroupId,
      this,
      parentDom.lynxGroupScope,
    );
    this.i18nManager = new I18nManager(
      this.backgroundThread,
      this.rootDom,
      initI18nResources,
    );
    this.mtsWasmBinding = new WASMJSBinding(
      this,
    );
    this.exposureServices = new ExposureServices(
      this,
    );
    this.intersectionObserverService = new IntersectionObserverService(this);
    this.backgroundThread.markTiming('create_lynx_start');
  }

  onPageConfigReady(config: PageConfig) {
    if (this.disposed || this.#pageConfig) {
      return;
    }
    // create element APIs
    this.#pageConfig = config;
    const enableCSSInheritance = config.enableCSSInheritance === 'true';
    if (!enableCSSInheritance) {
      const fontSheet = new CSSStyleSheet();
      fontSheet.insertRule(':host {}');
      this.rootDom.adoptedStyleSheets = [
        ...this.rootDom.adoptedStyleSheets,
        fontSheet,
      ];
      const hostRule = fontSheet.cssRules[0] as CSSStyleRule;
      hostRule.style.setProperty(
        '--lynx-host-font-family',
        getComputedStyle(this.parentDom).fontFamily,
      );
    }
    const enableCSSSelector = config['enableCSSSelector'] == 'true';
    const defaultDisplayLinear = config['defaultDisplayLinear'] == 'true';
    const defaultOverflowVisible = config['defaultOverflowVisible'] == 'true';
    Object.assign(
      this.mtsRealm.globalWindow,
      createElementAPI(
        this.rootDom,
        this.mtsWasmBinding,
        enableCSSSelector,
        defaultDisplayLinear,
        defaultOverflowVisible,
        this.transformVW,
        this.transformVH,
        this.transformREM,
        this.transformSP,
        enableCSSInheritance,
      ),
      createMainThreadGlobalAPIs(
        this,
      ),
    );
  }

  onStyleInfoReady(
    currentUrl: string,
    bundle: DecodedTemplate,
  ) {
    if (this.disposed) return;
    if (this.mtsWasmBinding.wasmContext) {
      const resource = bundle.styleSheet;
      if (resource) {
        this.mtsWasmBinding.wasmContext.push_style_sheet(
          resource,
          this.templateUrl === currentUrl ? undefined : currentUrl,
        );
      }
    }
  }

  /** The last bundle passed to `replaceStyleSheetWithBase64`, per entry url. */
  readonly #replacedStyleSheets = new Map<string, string>();

  /**
   * Replaces the style sheets of the card, or of the lazy bundle `entry`, with
   * the StyleInfo of `base64Bundle`: a web bundle that the CSS hot update of
   * `@lynx-js/css-extract-webpack-plugin` encodes from all the CSS of that
   * template.
   */
  replaceStyleSheetWithBase64(base64Bundle: string, entry?: string): void {
    const entryName =
      !entry || entry === '__Card__' || entry === this.templateUrl
        ? undefined
        : entry;
    const entryUrl = entryName ?? this.templateUrl;
    // The CSS hot update runtime calls this for each changed CSS id and for
    // each of its dependencies, all with the same bundle.
    if (this.#replacedStyleSheets.get(entryUrl) === base64Bundle) {
      return;
    }
    const wasmContext = this.mtsWasmBinding.wasmContext;
    if (!wasmContext) {
      return;
    }
    // A URL can have multiple decoded variants. Use the bundle installed in
    // this view, whose mode and transforms also apply to its hot updates.
    const bundle = entryName === undefined
      ? this.template
      : this.#decodedBundles.get(entryUrl);
    const config = bundle?.config;
    const resource = createStyleSheetResourceFromBundle(
      base64Bundle,
      getCSSScopeEntry(config ?? {}, entryUrl),
      config?.isLazy === 'true',
      config?.enableCSSSelector === 'true',
      this.transformVW,
      this.transformVH,
      this.transformREM,
      this.transformSP,
    );
    if (!resource) {
      return;
    }
    try {
      wasmContext.replace_style_sheet(resource, entryName);
    } finally {
      // The style manager keeps its own copy.
      resource.free();
    }
    this.#replacedStyleSheets.set(entryUrl, base64Bundle);
  }

  #startWebWorker(processedData: Cloneable) {
    this.backgroundThread.startWebWorker(
      processedData,
      this.globalprops,
      this.template!.config!.cardType,
      this.template?.customSections as Record<
        string,
        Cloneable
      >,
      this.#nativeModulesMap,
      this.#napiModulesMap,
    );
  }

  async #runMarkupResources(resources: string, urlMap: Record<string, string>) {
    this.markupController = new AbortController();
    const styles = await runMarkupResources(
      JSON.parse(resources),
      this.parentDom,
      this.mtsRealm,
      urlMap,
      this.markupController.signal,
      (source, async) => {
        // A background tag may precede main-thread data processing.
        this.#startWebWorker(this.initData);
        void this.backgroundThread.runMarkupScript(source, async);
      },
    );
    if (!styles.length || this.disposed) return;
    const sheet = await templateManager.compileMarkupStyles(
      styles,
      this.#pageConfig?.enableCSSSelector === 'true',
      [this.transformVW, this.transformVH, this.transformREM, this.transformSP],
    );
    try {
      if (!this.disposed) {
        this.mtsWasmBinding.wasmContext?.push_style_sheet(sheet, undefined);
      }
    } finally {
      sheet.free();
    }
  }

  async onMTSScriptsLoaded(
    currentUrl: string,
    isLazy: boolean,
    bundle: DecodedTemplate,
  ) {
    if (this.disposed) return;
    this.backgroundThread.markTiming('lepus_execute_start');
    this.#decodedBundles.set(currentUrl, bundle);
    const urlMap = bundle.lepusCode as Record<string, string>;
    this.lepusCodeUrls.set(
      currentUrl,
      urlMap,
    );
    // External section names are arbitrary, including `root`. Register them
    // for `lynx.loadScript`, but only the entry card starts the page lifecycle.
    if (
      currentUrl === this.templateUrl
      && !isLazy
      && bundle.config?.isExternalBundle !== 'true'
      && urlMap?.['root']
    ) {
      await this.mtsRealm.loadScript(
        urlMap['root'],
        getExecutionSourceURL(this.getBundleSourceURL(currentUrl), 'root'),
      );
      if (this.disposed) return;
      const resources = this.#pageConfig?.lynxXMLResources;
      if (resources && currentUrl === this.templateUrl) {
        try {
          await this.#runMarkupResources(resources, urlMap);
        } catch (error) {
          console.error(
            '[lynx-web] Failed to process Lynx XML resources',
            error,
          );
        }
      }
      if (this.disposed) return;
      this.onMTSScriptsExecuted();
    }
  }

  /**
   * Deliver an engine lifecycle event to the main-thread script with the
   * "listener wins, else direct call" fallback semantics. See
   * {@link dispatchEngineEventWithFallback}.
   */
  #dispatchEngineEvent(
    eventName: string,
    directCall: () => void,
    args: unknown[],
  ): void {
    dispatchEngineEventWithFallback(
      this.engineContext,
      eventName,
      directCall,
      args,
    );
  }

  onMTSScriptsExecuted() {
    this.#mtsScriptsExecuted = true;
    this.backgroundThread.markTiming('lepus_execute_end');
    this.webElementsLoadingPromises.length = 0;
    this.backgroundThread.markTiming('data_processor_start');
    const processedData = this.#pageConfig?.['enableJSDataProcessor'] !== 'true'
        && this.mainThreadGlobalThis.processData
      ? this.mainThreadGlobalThis.processData?.(
        this.initData,
        this.#initDataProcessorName,
      )
      : this.initData;
    this.backgroundThread.markTiming('data_processor_end');
    this.#startWebWorker(processedData);
    if (this.isSSR) {
      this.rootDom.querySelector('[part="page"]')?.remove();
    }
    this.#dispatchEngineEvent(
      EngineMessageEventType.RenderPage,
      () => this.mainThreadGlobalThis.renderPage?.(processedData),
      [processedData],
    );
    this.mainThreadGlobalThis.__FlushElementTree();
  }

  async onBTSScriptsLoaded(
    url: string,
    isExternalBundle: boolean,
    bundle: DecodedTemplate,
  ) {
    if (this.disposed) return;
    const btsUrls = bundle.backgroundCode as Record<
      string,
      string
    >;
    await this.backgroundThread.updateBTSChunk(
      url,
      btsUrls,
      isExternalBundle,
      bundle.sourceURL ?? new URL(url, location.href).href,
    );
    if (this.disposed) return;
    // External and lazy bundles can finish before the entry manifest arrives.
    // Only the entry bundle may start its app-service module.
    if (
      url === this.templateUrl
      && !isExternalBundle
      && bundle.config?.isLazy !== 'true'
    ) {
      this.backgroundThread.startBTS();
    }
  }

  getBundleSourceURL(url: string): string {
    const bundle = this.#decodedBundles.get(url)
      ?? (url === this.templateUrl ? this.template : undefined);
    return bundle?.sourceURL ?? new URL(url, location.href).href;
  }

  loadUnknownElement(tagName: string) {
    if (tagName.includes('-') && !customElements.get(tagName)) {
      this.rootDom.dispatchEvent(
        new CustomEvent(loadUnknownElementEventName, {
          detail: {
            tagName,
          },
        }),
      );
      this.webElementsLoadingPromises.push(
        customElements.whenDefined(tagName).then(() => {}),
      );
    }
  }

  queryComponent(url: string): Promise<unknown> {
    const installation = this.#installBundle(
      url,
      {
        enableCSSSelector: this.#pageConfig!['enableCSSSelector'],
      },
    );
    if (installation.componentExports) {
      return installation.componentExports;
    }
    const promise = installation.decoded.then(bundle => {
      const cached = this.#lazyBundleLoadCache.get(url);
      if (cached) return cached;
      const evaluation = (async () => {
        if (this.disposed) return undefined;
        const urlMap = bundle.lepusCode;
        const rootUrl = urlMap?.['root'];
        if (!rootUrl) {
          throw new Error(`[lynx-web] Missing root URL for component: ${url}`);
        }
        let lepusRootChunkExport = await this.mtsRealm.loadScript(
          rootUrl,
          getExecutionSourceURL(
            bundle.sourceURL ?? this.getBundleSourceURL(url),
            'root',
          ),
        );
        if (this.disposed) return undefined;
        lepusRootChunkExport = this.mainThreadGlobalThis.processEvalResult?.(
          lepusRootChunkExport,
          url,
        ) ?? lepusRootChunkExport;
        return lepusRootChunkExport;
      })();
      const retryableEvaluation = evaluation.catch(error => {
        if (this.#lazyBundleLoadCache.get(url) === retryableEvaluation) {
          this.#lazyBundleLoadCache.delete(url);
        }
        throw error;
      });
      this.#lazyBundleLoadCache.set(url, retryableEvaluation);
      return retryableEvaluation;
    });
    const retryable = promise.catch(error => {
      if (installation.componentExports === retryable) {
        installation.componentExports = undefined;
      }
      throw error;
    });
    installation.componentExports = retryable;
    return retryable;
  }

  /**
   * Fetch + decode + cache an external `.lynx.bundle` for `lynx.fetchBundle`.
   * Reuses the same machinery as {@link queryComponent} — the shared decode
   * worker and `onStyleInfoReady`, which applies the bundle's
   * pre-processed style section via the wasm style engine — but does not load a
   * lepus root chunk. Resolves to a response object (never rejects) so the
   * externals plugin can branch on `code`.
   */
  loadExternalBundle(
    url: string,
    options?: FetchBundleOptions,
  ): Promise<ExternalBundleResponse> {
    const isLazyBundle = options?.isLazyBundle === true;
    const installation = this.#installBundle(
      url,
      {
        enableCSSSelector: this.#pageConfig!['enableCSSSelector'],
        // Preserve lazy components' callable main-thread wrappers. Their CSS
        // scope is determined by the encoded lazyBundleFetcher.
        isLazy: isLazyBundle ? 'true' : 'false',
        // Mark the bundle external so the decode worker wraps its mts
        // (`lepusCode`) chunks with a CommonJS `module`/`exports` env.
        isExternalBundle: isLazyBundle ? 'false' : 'true',
      },
    );
    installation.externalResponse ??= installation.decoded.then(
      () => ({ url, code: 0, errorMsg: '' }),
      (error) => ({
        url,
        code: -1,
        errorMsg: (error as Error)?.message ?? String(error),
      }),
    );
    return installation.externalResponse;
  }

  #installBundle(
    url: string,
    overrideConfig: Record<string, string>,
  ): BundleInstallation {
    const configKey = JSON.stringify(overrideConfig);
    const previous = this.#bundleInstallations.get(url);
    if (previous?.configKey === configKey) return previous;
    // Decoded resources are cached by TemplateManager. This view has only one
    // active registration per URL, so switching modes must replay that resource
    // even when the requested mode was installed successfully in the past.
    // A pending component evaluation can load nested chunks by this URL too.
    // Keep its registration until evaluation finishes before replacing it.
    const previousCompletion = previous?.componentExports ?? previous?.decoded;
    const promise =
      (previousCompletion?.catch(() => undefined) ?? Promise.resolve())
        .then(() =>
          templateManager.fetchBundle(
            url,
            Promise.resolve(this),
            this.parentDom,
            this.transformVW,
            this.transformVH,
            this.transformREM,
            this.transformSP,
            overrideConfig,
          )
        ).then(bundle => {
          if (!this.disposed) {
            this.#decodedBundles.set(url, bundle);
            // A different decode mode can replace the same URL's styles.
            this.#replacedStyleSheets.delete(url);
          }
          return bundle;
        });
    const installation = { configKey, decoded: promise };
    this.#bundleInstallations.set(url, installation);
    void promise.catch(() => {
      if (this.#bundleInstallations.get(url) === installation) {
        this.#bundleInstallations.delete(url);
      }
    });
    return installation;
  }

  async updateData(
    data: Cloneable,
    processorName?: string,
  ): Promise<void> {
    if (this.disposed) return;
    if (!this.#mtsScriptsExecuted) {
      this.initData = data;
      this.#initDataProcessorName = processorName;
      return;
    }
    const processedData = this.#pageConfig?.['enableJSDataProcessor'] !== 'true'
        && this.mainThreadGlobalThis.processData
      ? this.mainThreadGlobalThis.processData(data, processorName)
      : data;
    this.#dispatchEngineEvent(
      EngineMessageEventType.UpdatePage,
      () =>
        this.mainThreadGlobalThis.updatePage?.(processedData, {
          processorName,
        }),
      [processedData, { processorName }],
    );
    await this.backgroundThread.updateData(processedData, { processorName });
  }

  async updateGlobalProps(data: Cloneable) {
    // `__UpdateGlobalProps` has no legacy global-function counterpart on web
    // (the engine calls `kUpdateGlobalProps`, which web-platform never
    // exposed), so the fallback branch is a no-op: cards that subscribe get
    // the event, and everything else keeps relying solely on the
    // background-thread notification below.
    this.#dispatchEngineEvent(
      EngineMessageEventType.UpdateGlobalProps,
      () => {},
      [data],
    );
    await this.backgroundThread.updateGlobalProps(data);
  }

  reportError(error: Error, release: string, fileName: string) {
    this.rootDom.dispatchEvent(
      new CustomEvent('error', {
        detail: {
          sourceMap: {
            offset: {
              line: 2,
              col: 0,
            },
          },
          error,
          release,
          fileName,
        },
        bubbles: true,
        cancelable: true,
        composed: true,
      }),
    );
  }

  async [Symbol.asyncDispose]() {
    this.disposed = true;
    this.markupController?.abort();
    // Give the card a chance to clean up (remove element listeners, notify the
    // background thread) while the element tree and wasmContext are still
    // alive. Mirrors the `__DestroyLifetime` dispatch in
    // `LynxShell::Destroy` / `BTSRuntime`, which likewise fires before the
    // engine is torn down. `dispatchEvent` runs listeners synchronously, so
    // the card's cleanup has completed by the time this returns.
    disposeHostContexts(this.engineContext, this.nativeContext);
    this.coreContext.dispose();
    this.boundingClientRectService.dispose();
    this.intersectionObserverService.dispose();
    await this.backgroundThread[Symbol.asyncDispose]();
    this.exposureServices.dispose();
    // Detach DOM event listeners synchronously. Some (keydown/keyup) are
    // bound on `document`, so deferring removal to the idle callback below
    // would leave stale handlers firing against a torn-down wasmContext.
    this.mtsWasmBinding.disposeEventListeners();
    requestIdleCallbackImpl(() => {
      this.mtsWasmBinding.dispose();
    });
  }
}
