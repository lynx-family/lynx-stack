// Copyright 2023 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type {
  Cloneable,
  I18nResourceTranslationOptions,
  InitI18nResources,
  LynxGroupScope,
  MainThreadModule,
  NapiModulesCall,
  NapiModulesMap,
  NativeModulesCall,
  NativeModulesInitData,
  NativeModulesMap,
} from '../../types/index.js';
import { lynxDisposedAttribute } from '../../constants.js';
import { createIFrameRealm } from './createIFrameRealm.js';
import type { LynxViewInstance } from './LynxViewInstance.js';
import type { LynxFetchEvent } from './LynxFetchEvent.js';
import { templateManager } from './TemplateManager.js';
export type { NapiModulesCall };
import(
  /* webpackChunkName: "web-core-main-chunk" */
  /* webpackFetchPriority: "high" */
  './LynxViewInstance.js'
);
export interface BrowserConfig {
  pixelRatio?: number;
  pixelWidth?: number;
  pixelHeight?: number;
  [key: string]: any;
}

/**
 * Based on our experiences, these elements are almost used in all lynx cards.
 */

/**
 * @property {string} url [required] (attribute: "url") The url of the entry of your Lynx card
 * @property {Cloneable} globalProps [optional] (attribute: "global-props") The globalProps value of this Lynx card
 * @property {Cloneable} initData [optional] (attribute: "init-data") The initial data of this Lynx card
 * @property {NativeModulesMap} nativeModulesMap [optional] use to customize NativeModules. key is module-name, value is esm url.
 * A `LynxConsoleModule` whose factory returns a Console-like object provides
 * the lexical `console` for this view's background bundles.
 * @property {NativeModulesInitData} nativeModulesInitData [optional] per-module structured-cloneable initial data passed via the 3rd context argument (`{ initData }`) to background NativeModules factories.
 * @property {NativeModulesCall} onNativeModulesCall [optional] the NativeModules value handler. Arguments will be cached before this property is assigned.
 * @property {"auto" | null} height [optional] (attribute: "height") set it to "auto" for height auto-sizing
 * @property {"auto" | null} width [optional] (attribute: "width") set it to "auto" for width auto-sizing
 * @property {NapiModulesMap} napiModulesMap [optional] the napiModule which is called in lynx-core. key is module-name, value is esm url.
 * @property {NapiModulesCall} onNapiModulesCall [optional] the NapiModule value handler.
 * @property {string[]} injectStyleRules [optional] the css rules which will be injected into shadowroot. Each items will be inserted by `insertRule` method. @see https://developer.mozilla.org/docs/Web/API/CSSStyleSheet/insertRule
 * @property {number} lynxGroupId [optional] (attribute: "lynx-group-id") the background shared context id, which is used to share webworker between different lynx cards
 * @property {"document" | "page"} lynxGroupScope [optional] (attribute: "lynx-group-scope") how far views with the same lynxGroupId share a webworker. "document" (default) shares it within one document, "page" also shares it between the same-origin frames of the top-level page
 * @property {InitI18nResources} initI18nResources [optional] the complete set of i18nResources that on the container side, which can be obtained synchronously by _I18nResourceTranslation
 *
 * @event error lynx card fired an error
 * @event i18nResourceMissed i18n resource cache miss
 * @event devtoolMessage a devtool event dispatched by the background thread
 * @event fetch a {@link LynxFetchEvent} fired before the view fetches a template bundle or an asynchronously loaded background script over http(s); call `respondWith()` to provide the response
 *
 * @example
 * HTML Example
 *
 * Note that you should declarae the size of lynx-view
 *
 * ```html
 * <lynx-view url="https://path/to/main.web.bundle" init-data="{}" global-props="{}" style="height:300px;width:300px">
 * </lynx-view>
 * ```
 *
 * React 19 Example
 * ```jsx
 * <lynx-view url={myLynxCardUrl} initData={{}} globalProps={{}} style={{height:'300px', width:'300px'}}>
 * </lynx-view>
 * ```
 */
export class LynxViewElement extends HTMLElement {
  static lynxViewCount = 0;
  static tag = 'lynx-view' as const;
  static observedAttributeAsProperties = [
    'url',
    'src',
    'global-props',
    'init-data',
    'data',
    'browser-config',
    'transform-vw',
    'transform-vh',
    'transform-rem',
    'transform-sp',
  ];
  /**
   * @private
   */
  static observedAttributes = LynxViewElement.observedAttributeAsProperties.map(
    nm => nm.toLowerCase(),
  );
  #instance?: LynxViewInstance;

  #connected = false;
  #url?: string;

  #nativeModulesMap?: NativeModulesMap;
  /**
   * Enables profiling for this view when browser User Timing is available.
   *
   * Reflects the `is-profiling` attribute. An absent attribute or the value
   * `"false"` disables profiling. Set this before loading the view. The value
   * is read once per view instance; changes require reloading the view.
   *
   * @defaultValue false
   * @example
   * ```html
   * <lynx-view is-profiling url="https://example.com/main.web.bundle"></lynx-view>
   * ```
   */
  get isProfiling(): boolean {
    const value = this.getAttribute('is-profiling');
    return value !== null && value !== 'false';
  }
  set isProfiling(value: boolean) {
    if (value) {
      this.setAttribute('is-profiling', '');
    } else {
      this.removeAttribute('is-profiling');
    }
  }

  /**
   * Resolves image source and placeholder URLs before loading them.
   *
   * Set this synchronous hook before loading the view. It receives the original
   * attribute value for images in this view's shadow root, including placeholder
   * preloads and error fallbacks. Image attributes retain their original values.
   * Images resolve their URLs again when connected or moved to another view.
   * Changing the hook does not reload images that are already connected.
   *
   * @defaultValue undefined; image URLs are used unchanged.
   * @example
   * ```ts
   * view.resolveResource = (src) => new URL(src, 'https://example.com/assets/').href;
   * ```
   */
  declare resolveResource?: (src: string) => string;

  /**
   * @public
   * @property nativeModulesMap
   * @default {}
   * A `LynxConsoleModule` whose factory returns a Console-like object provides
   * the lexical `console` for this view's background bundles.
   */
  get nativeModulesMap(): NativeModulesMap | undefined {
    return this.#nativeModulesMap;
  }
  set nativeModulesMap(val: NativeModulesMap | undefined) {
    this.#nativeModulesMap = val;
  }

  /**
   * Per-module structured-cloneable initial data passed synchronously via the
   * 3rd context argument (`{ initData }`) to background native module
   * factories (`nativeModulesMap`).
   *
   * Set this property before loading the view. The value is read once per view
   * instance; changes require reloading the view.
   *
   * @defaultValue undefined
   */
  nativeModulesInitData: NativeModulesInitData | undefined;

  /**
   * Host-provided modules exposed synchronously through main-thread `lynx.module(name)`.
   *
   * Set this property before loading the view for first-frame calls. Each lookup
   * reads the current map, so replacing or removing modules takes effect on the
   * next lookup. The host controls which methods are available and keeps any
   * shared data in sync with the background thread.
   *
   * @defaultValue undefined
   * @example
   * ```ts
   * view.mainThreadModules = {
   *   DeviceInfo: {
   *     invoke(method) {
   *       if (method === 'getPlatform') return 'web';
   *       throw new Error(`Unknown method: ${method}`);
   *     },
   *   },
   * };
   * ```
   */
  mainThreadModules: Record<string, MainThreadModule> | undefined;

  /**
   * @param
   * @property napiModulesMap
   * @default {}
   */
  napiModulesMap: NapiModulesMap | undefined;

  /**
   * @param
   * @property
   */
  onNapiModulesCall: NapiModulesCall | undefined;

  #browserConfig?: BrowserConfig;
  /**
   * @public
   * @property browserConfig
   */
  get browserConfig(): BrowserConfig | undefined {
    return this.#browserConfig;
  }
  set browserConfig(val: string | BrowserConfig | undefined) {
    if (typeof val === 'string') {
      try {
        this.#browserConfig = JSON.parse(val);
      } catch (e) {
        console.error('Invalid browser-config', e);
      }
    } else {
      this.#browserConfig = val;
    }
  }

  #transformVW: boolean = false;
  /**
   * @public
   * @property transformVW
   * Enable evaluating vw subset to the current LynxView container width
   */
  get transformVW(): boolean {
    return this.#transformVW;
  }
  set transformVW(val: boolean) {
    this.#transformVW = val;
    if (val) {
      this.setAttribute('transform-vw', '');
    } else {
      this.removeAttribute('transform-vw');
    }
  }

  #transformVH: boolean = false;
  /**
   * @public
   * @property transformVH
   * Enable evaluating vh subset to the current LynxView container height
   */
  get transformVH(): boolean {
    return this.#transformVH;
  }
  set transformVH(val: boolean) {
    this.#transformVH = val;
    if (val) {
      this.setAttribute('transform-vh', '');
    } else {
      this.removeAttribute('transform-vh');
    }
  }

  #transformREM: boolean = false;
  /**
   * @public
   * @property transformREM
   * Enable evaluating rem unit to the current CSS var(--rem-unit)
   */
  get transformREM(): boolean {
    return this.#transformREM;
  }
  set transformREM(val: boolean) {
    this.#transformREM = val;
    if (val) {
      this.setAttribute('transform-rem', '');
    } else {
      this.removeAttribute('transform-rem');
    }
  }

  #transformSP: boolean = false;
  /**
   * @public
   * @property transformSP
   * Enable evaluating sp unit to the current CSS var(--sp-unit)
   */
  get transformSP(): boolean {
    return this.#transformSP;
  }
  set transformSP(val: boolean) {
    this.#transformSP = val;
    if (val) {
      this.setAttribute('transform-sp', '');
    } else {
      this.removeAttribute('transform-sp');
    }
  }

  constructor() {
    super();
    if (!this.onNativeModulesCall) {
      this.onNativeModulesCall = (name, data, moduleName) => {
        return new Promise((resolve) => {
          this.#cachedNativeModulesCall.push({
            args: [name, data, moduleName],
            resolve,
          });
        });
      };
    }
  }

  /**
   * @public
   * @property the url of lynx view output entry file
   */
  get url(): string | undefined {
    return this.#url;
  }
  set url(val: string | undefined) {
    if (this.#url === val) {
      return;
    }
    this.#url = val;
    this.#render();
  }

  get src(): string | undefined {
    return this.url;
  }
  set src(val: string | undefined) {
    this.url = val;
  }

  #globalProps: Cloneable = {};
  /**
   * @public
   * @property globalProps
   * @default {}
   */
  get globalProps(): Cloneable {
    return this.#globalProps;
  }
  set globalProps(val: string | Cloneable) {
    const nextGlobalProps = typeof val === 'string' ? JSON.parse(val) : val;
    this.#globalProps = nextGlobalProps;
    this.#instance?.updateGlobalProps(nextGlobalProps);
  }

  get ['global-props'](): Cloneable {
    return this.globalProps;
  }
  set ['global-props'](val: string | Cloneable) {
    this.globalProps = val;
  }

  #initData: Cloneable = {};
  /**
   * @public
   * @property initData
   * @default {}
   */
  get initData(): Cloneable {
    return this.#initData;
  }
  set initData(val: string | Cloneable) {
    const nextInitData = typeof val === 'string' ? JSON.parse(val) : val;
    this.updateData(nextInitData);
  }

  get ['init-data'](): Cloneable {
    return this.initData;
  }
  set ['init-data'](val: string | Cloneable) {
    this.initData = val;
  }

  get data(): Cloneable {
    return this.initData;
  }
  set data(val: string | Cloneable) {
    this.initData = val;
  }

  #initI18nResources: InitI18nResources = [];
  /**
   * @public
   * @property initI18nResources
   * @default []
   */
  get initI18nResources(): InitI18nResources {
    return this.#initI18nResources;
  }
  set initI18nResources(val: string | InitI18nResources) {
    if (typeof val === 'string') {
      this.#initI18nResources = JSON.parse(val);
    } else {
      this.#initI18nResources = val;
    }
  }

  /**
   * @public
   * @method
   * Update the i18n resources for the given translation options.
   */
  updateI18nResources(
    data: InitI18nResources,
    options: I18nResourceTranslationOptions,
  ) {
    this.#instance?.i18nManager.updateData(data, options);
  }

  #cachedNativeModulesCall: Array<
    {
      args: [name: string, data: any, moduleName: string];
      resolve: (ret: unknown) => void;
    }
  > = [];
  #onNativeModulesCall?: NativeModulesCall;
  /**
   * @param
   * @property
   */
  get onNativeModulesCall(): NativeModulesCall | undefined {
    return this.#onNativeModulesCall;
  }
  set onNativeModulesCall(handler: NativeModulesCall) {
    this.#onNativeModulesCall = handler;
    for (const callInfo of this.#cachedNativeModulesCall) {
      callInfo.resolve(handler.apply(undefined, callInfo.args));
    }
    this.#cachedNativeModulesCall = [];
  }

  /**
   * @param
   * @property
   */
  get lynxGroupId(): number | undefined {
    return this.getAttribute('lynx-group-id')
      ? Number(this.getAttribute('lynx-group-id')!)
      : undefined;
  }
  set lynxGroupId(val: number | undefined) {
    if (val) {
      this.setAttribute('lynx-group-id', val.toString());
    } else {
      this.removeAttribute('lynx-group-id');
    }
  }

  /**
   * Selects how far views with the same `lynx-group-id` share a background
   * worker.
   *
   * - `"document"` shares it between the views in this document.
   * - `"page"` also shares it between the same-origin frames of a top-level
   *   page. Other tabs never share it. Frames whose builds load different
   *   worker scripts do not share it either.
   *
   * If all frames from this view up to the page are same-origin, the page owns
   * a dedicated worker. Otherwise, such as when another site embeds several
   * frames of this site, they use a shared worker. Its console is not part of
   * the page's, and it needs `SharedWorker` support. If that is missing, or
   * this frame is inside a shadow root of its parent, the view logs a warning
   * and uses `"document"`.
   *
   * Reflects the `lynx-group-scope` attribute, and has no effect without
   * `lynx-group-id`. The value is read once per view instance; changes require
   * reloading the view.
   *
   * @defaultValue `"document"`
   * @example
   * ```html
   * <lynx-view lynx-group-id="1" lynx-group-scope="page" url="https://example.com/main.web.bundle"></lynx-view>
   * ```
   */
  get lynxGroupScope(): LynxGroupScope {
    return (this.getAttribute('lynx-group-scope')
      || 'document') as LynxGroupScope;
  }
  set lynxGroupScope(val: LynxGroupScope | undefined) {
    if (val) {
      this.setAttribute('lynx-group-scope', val);
    } else {
      this.removeAttribute('lynx-group-scope');
    }
  }

  /**
   * @public
   * @method
   * update the `__initData` and trigger essential flow
   */
  updateData(
    data: Cloneable,
    processorName?: string,
    callback?: () => void,
  ) {
    this.#initData = data;
    this.#instance?.updateData(data, processorName).then(() => {
      callback?.();
    });
  }

  /**
   * @public
   * @method
   * update the `__globalProps`
   */
  updateGlobalProps(data: Cloneable) {
    this.globalProps = data;
  }

  /**
   * @public
   * @method
   * send global events, which can be listened to using the GlobalEventEmitter
   */
  sendGlobalEvent(eventName: string, params: Cloneable[]) {
    this.#instance?.backgroundThread.sendGlobalEvent(eventName, params);
  }

  /**
   * @public
   * @method
   * send a devtool event to the background thread, which can be listened to
   * using `lynx.getDevtool().addEventListener()`
   */
  sendDevtoolEvent(eventName: string, data: string) {
    this.#instance?.backgroundThread.sendDevtoolEvent({
      type: eventName,
      data,
    });
  }

  /**
   * @public
   * @method
   * send a structured-cloneable event to a background native module registered
   * in `nativeModulesMap`, which can be received via `context.setEventHandler(handler)`
   * in the module factory.
   */
  sendNativeModuleEvent(moduleName: string, data: unknown) {
    this.#instance?.backgroundThread.sendNativeModuleEvent(moduleName, data);
  }

  /**
   * @public
   * @method
   * reload the current page
   */
  reload() {
    this.removeAttribute('ssr');
    this.#render();
  }

  /**
   * @override
   * "false" value will be omitted
   *
   * See {@link https://developer.mozilla.org/docs/Web/API/Element/setAttribute | HTMLElement.setAttribute}.
   */
  override setAttribute(qualifiedName: string, value: string): void {
    if (value === 'false') {
      this.removeAttribute(qualifiedName);
    } else {
      super.setAttribute(qualifiedName, value);
    }
  }

  /**
   * @private
   */
  attributeChangedCallback(
    name: string,
    oldValue: string | null,
    newValue: string | null,
  ) {
    if (oldValue !== newValue) {
      switch (name) {
        case 'url':
        case 'src':
          this.url = newValue ?? undefined;
          break;
        case 'global-props':
          this.globalProps = newValue ? JSON.parse(newValue) : {};
          break;
        case 'browser-config':
          this.browserConfig = newValue ? JSON.parse(newValue) : undefined;
          break;
        case 'init-data':
        case 'data':
          this.initData = newValue ? JSON.parse(newValue) : {};
          break;
        case 'transform-vw':
          this.transformVW = newValue !== 'false' && newValue !== null;
          break;
        case 'transform-vh':
          this.transformVH = newValue !== 'false' && newValue !== null;
          break;
        case 'transform-rem':
          this.transformREM = newValue !== 'false' && newValue !== null;
          break;
        case 'transform-sp':
          this.transformSP = newValue !== 'false' && newValue !== null;
          break;
      }
    }
  }

  public injectStyleRules?: string[];
  /** @internal */
  public inspector?: { reset(notify?: boolean): void };

  #disposePromise?: Promise<void>;

  /**
   * @private
   */
  disconnectedCallback() {
    this.#connected = false;
    this.#disposeInstance();
  }

  async #disposeInstance() {
    if (this.#disposePromise) {
      return this.#disposePromise;
    }
    const dispose = async () => {
      this.shadowRoot?.querySelector('[part="page"]')
        ?.setAttribute(
          lynxDisposedAttribute,
          '',
        );
      const oldInstance = this.#instance;
      this.#instance = undefined;
      if (oldInstance) {
        await oldInstance[Symbol.asyncDispose]();
      }
      if (this.shadowRoot) {
        this.shadowRoot.innerHTML = '';
        this.shadowRoot.adoptedStyleSheets = [];
      }
      this.inspector?.reset(false);
    };

    this.#disposePromise = dispose();
    await this.#disposePromise;
    this.#disposePromise = undefined;
  }

  /**
   * @#the flag to group all changes into one render operation
   */
  #rendering = false;

  /**
   * @private
   */
  async #render() {
    if (!this.#rendering && this.#connected && this.#url) {
      this.#rendering = true;
      if (!this.shadowRoot) {
        this.attachShadow({ mode: 'open' });
      }

      if (this.#instance || this.#disposePromise) {
        await this.#disposeInstance();
      }
      const mtsRealmPromise = createIFrameRealm(this.shadowRoot!);
      queueMicrotask(async () => {
        if (this.injectStyleRules && this.injectStyleRules.length > 0) {
          const styleSheet = new CSSStyleSheet();
          for (const rule of this.injectStyleRules) {
            styleSheet.insertRule(rule);
          }
          this.shadowRoot!.adoptedStyleSheets = this.shadowRoot!
            .adoptedStyleSheets.concat(styleSheet);
        }
        const mtsRealm = await mtsRealmPromise;
        if (!this.#connected) {
          this.#rendering = false;
          return;
        }
        if (this.#url) {
          const lynxViewInstance = import(
            /* webpackChunkName: "web-core-main-chunk" */
            /* webpackFetchPriority: "high" */
            './LynxViewInstance.js'
          ).then(({ LynxViewInstance }) => {
            const isSSR = this.hasAttribute('ssr');
            if (isSSR) {
              // Keep the SSR host visible while the client bundle loads; without
              // the `ssr` attribute, `lynx-view` falls back to `display: none`
              // until the first `__FlushElementTree()`.
              if (!this.style.display) {
                this.style.display = 'flex';
              }
              this.removeAttribute('ssr');
            }

            return new LynxViewInstance(
              this,
              this.initData,
              this.globalProps,
              this.#url!,
              this.shadowRoot!,
              mtsRealm,
              isSSR,
              lynxGroupId,
              this.nativeModulesMap,
              this.napiModulesMap,
              this.#initI18nResources,
              this.transformVW,
              this.transformVH,
              this.transformREM,
              this.transformSP,
              this.browserConfig,
            );
          });
          templateManager.fetchBundle(
            this.#url,
            lynxViewInstance,
            this,
            this.transformVW,
            this.transformVH,
            this.transformREM,
            this.transformSP,
            undefined, // overrideConfig
          );

          const lynxGroupId = this.lynxGroupId;
          const instance = await lynxViewInstance;
          if (!this.#connected) {
            this.#rendering = false;
            void instance[Symbol.asyncDispose]();
            return;
          }
          this.#instance = instance;
          this.#rendering = false;
        }
      });
    }
  }

  #upgradeProperty(prop: string) {
    if (Object.prototype.hasOwnProperty.call(this, prop)) {
      const value = (this as any)[prop];
      delete (this as any)[prop];
      (this as any)[prop] = value;
    }
  }

  /**
   * @private
   */
  connectedCallback() {
    this.#upgradeProperty('nativeModulesMap');
    this.#upgradeProperty('url');
    this.#upgradeProperty('src');
    this.#upgradeProperty('globalProps');
    this.#upgradeProperty('global-props');
    this.#upgradeProperty('initData');
    this.#upgradeProperty('init-data');
    this.#upgradeProperty('data');
    this.#upgradeProperty('browserConfig');
    this.#upgradeProperty('transformVW');
    this.#upgradeProperty('transformVH');
    this.#upgradeProperty('transformREM');
    this.#upgradeProperty('transformSP');
    this.#upgradeProperty('isProfiling');
    this.#upgradeProperty('lynxGroupScope');
    if (this.url) {
      this.#url = this.url;
    }
    this.#connected = true;
    this.#render();
  }
}

if (customElements.get(LynxViewElement.tag)) {
  console.error(`[${LynxViewElement.tag}] has already been defined`);
} else {
  customElements.define(LynxViewElement.tag, LynxViewElement);
}
