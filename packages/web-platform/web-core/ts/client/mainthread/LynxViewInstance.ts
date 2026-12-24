/*
 * Copyright 2025 The Lynx Authors. All rights reserved.
 * Licensed under the Apache License Version 2.0 that can be found in the
 * LICENSE file in the root directory of this source tree.
 */
import type {
  Cloneable,
  ExternalBundleResponse,
  InitI18nResources,
  InvokeUIMethodPAPI,
  JSRealm,
  MainThreadGlobalThis,
  NapiModulesMap,
  NativeModulesInitData,
  NativeModulesMap,
  PageConfig,
} from '../../types/index.js';
import {
  EngineMessageEventType,
  loadUnknownElementEventName,
  systemInfoBase,
} from '../../constants.js';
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

  // A `.web.bundle` url is only ever loaded one way — as a lazy component
  // (`queryComponent`) or as an external bundle (`loadExternalBundle`), never
  // both — so both share a single per-url promise cache.
  #bundleLoadCache: Map<string, Promise<unknown>> = new Map();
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
  ) {
    if (this.mtsWasmBinding.wasmContext) {
      const resource = templateManager.getStyleSheet(currentUrl);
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
    const config = templateManager.getBundle(entryUrl)?.config;
    const resource = createStyleSheetResourceFromBundle(
      base64Bundle,
      entryName,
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
      templateManager.getBundle(this.templateUrl)!.config!.cardType,
      templateManager.getBundle(this.templateUrl)?.customSections as Record<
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

  async onMTSScriptsLoaded(currentUrl: string, isLazy: boolean) {
    if (this.disposed) return;
    this.backgroundThread.markTiming('lepus_execute_start');
    const urlMap = templateManager.getBundle(currentUrl)
      ?.lepusCode as Record<string, string>;
    this.lepusCodeUrls.set(
      currentUrl,
      urlMap,
    );
    // External bundles register their mts chunks here (so `lynx.loadScript` can
    // load them on demand) but have no `root` chunk to auto-execute, so the
    // `urlMap['root']` guard skips the page render for them.
    if (!isLazy && urlMap && urlMap['root']) {
      await this.mtsRealm.loadScript(
        urlMap['root'],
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
      const ssrPage = this.rootDom.querySelector(
        '[part="page"]',
      ) as HTMLElement | null;
      if (ssrPage && this.mainThreadGlobalThis.__LYNX_SSR_HYDRATE_SUPPORTED__) {
        this.mtsWasmBinding.adoptSSRPage?.(ssrPage as any);
        this.mainThreadGlobalThis.__LYNX_SSR_HYDRATE__ = true;
      } else {
        ssrPage?.remove();
      }
    }
    this.#dispatchEngineEvent(
      EngineMessageEventType.RenderPage,
      () => this.mainThreadGlobalThis.renderPage?.(processedData),
      [processedData],
    );
    this.mainThreadGlobalThis.__FlushElementTree();
  }

  async onBTSScriptsLoaded(url: string) {
    if (this.disposed) return;
    const btsUrls = templateManager.getBundle(url)
      ?.backgroundCode as Record<
        string,
        string
      >;
    await this.backgroundThread.updateBTSChunk(
      url,
      btsUrls,
    );
    if (this.disposed) return;
    // External and lazy bundles can finish before the entry manifest arrives.
    // Only the entry bundle may start its app-service module.
    if (url === this.templateUrl) {
      this.backgroundThread.startBTS();
    }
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
    if (this.#bundleLoadCache.has(url)) {
      return this.#bundleLoadCache.get(url)!;
    }
    const promise = templateManager.fetchBundle(
      url,
      Promise.resolve(this),
      this.parentDom,
      this.transformVW,
      this.transformVH,
      this.transformREM,
      this.transformSP,
      {
        enableCSSSelector: this.#pageConfig!['enableCSSSelector'],
      },
    )
      .then(async () => {
        if (this.disposed) return undefined;
        const urlMap = this.lepusCodeUrls.get(url);
        const rootUrl = urlMap?.['root'];
        if (!rootUrl) {
          throw new Error(`[lynx-web] Missing root URL for component: ${url}`);
        }
        let lepusRootChunkExport = await this.mtsRealm.loadScript(
          rootUrl,
        );
        if (this.disposed) return undefined;
        lepusRootChunkExport = this.mainThreadGlobalThis.processEvalResult?.(
          lepusRootChunkExport,
          url,
        ) ?? lepusRootChunkExport;
        return lepusRootChunkExport;
      });
    this.#bundleLoadCache.set(url, promise);
    return promise;
  }

  /**
   * Fetch + decode + cache an external `.lynx.bundle` for `lynx.fetchBundle`.
   * Reuses the same machinery as {@link queryComponent} — the shared decode
   * worker, the bundle cache, and `onStyleInfoReady`, which applies the bundle's
   * pre-processed style section via the wasm style engine — but does not load a
   * lepus root chunk. Resolves to a response object (never rejects) so the
   * externals plugin can branch on `code`.
   */
  loadExternalBundle(url: string): Promise<ExternalBundleResponse> {
    if (this.#bundleLoadCache.has(url)) {
      return this.#bundleLoadCache.get(url)! as Promise<ExternalBundleResponse>;
    }
    const promise = templateManager.fetchBundle(
      url,
      Promise.resolve(this),
      this.parentDom,
      this.transformVW,
      this.transformVH,
      this.transformREM,
      this.transformSP,
      {
        enableCSSSelector: this.#pageConfig!['enableCSSSelector'],
        // An external bundle ships global styles (they apply to the consumer's
        // elements), so decode its StyleInfo unscoped rather than scoping it to
        // the bundle url the way a lazy component's styles are scoped.
        isLazy: 'false',
        // Mark the bundle external so the decode worker wraps its mts
        // (`lepusCode`) chunks with a CommonJS `module`/`exports` env.
        isExternalBundle: 'true',
      },
    ).then(
      () => ({ url, code: 0, errorMsg: '' }),
      (error) => ({
        url,
        code: -1,
        errorMsg: (error as Error)?.message ?? String(error),
      }),
    );
    this.#bundleLoadCache.set(url, promise);
    return promise;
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
