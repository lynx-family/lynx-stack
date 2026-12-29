// Copyright 2023 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Derived from `packages/web-platform/web-core`,
// `ts/client/mainthread/LynxView.ts`.
//
// `LynxViewElement` is the package's public element. Its names, types, defaults and
// observable behaviour follow web-core's element, so the member order and the
// bodies stay those of the upstream file and a diff against it shows only the
// port.
//
// web-core's element is a shell over a `LynxViewInstance` that it builds
// from an iframe realm for the main-thread script and a bundle fetched by
// its template manager. Here the main-thread script runs beside the
// engine in a Worker of the page, and the bundle is the runtime's to
// fetch, so those three calls become one call of the factory registered
// through `instance.ts`; every other line of the render and dispose sequence is
// kept, including the re-checks of the connected state after each await. The
// differences that follow from an engine that lays the page out itself are
// listed in `docs/lynx-view-compat.md`.

import type { InspectedCard, InspectorHook } from '../shared/inspected-card.ts';
import { lynxViewTag } from '../shared/lynx-view-tag.ts';
import { lynxViewInstanceFactory, type LynxViewInstance } from './instance.ts';
import type {
  BrowserConfig,
  Cloneable,
  FallbackFontRequest,
  I18nResourceTranslationOptions,
  InitI18nResources,
  LynxGroupScope,
  NapiModulesCall,
  NapiModulesMap,
  NativeModulesCall,
  NativeModulesInitData,
  NativeModulesMap,
} from './types.ts';

export type { BrowserConfig, NapiModulesCall };

const lynxDisposedAttribute = 'l-disposed';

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
 * @property {string[]} injectStyleRules [optional] not applied by this runtime, which logs a warning at a render that finds rules in it. Declared because web-core has it
 * @property {number} lynxGroupId [optional] (attribute: "lynx-group-id") the background shared context id, which is used to share webworker between different lynx cards
 * @property {"document" | "page"} lynxGroupScope [optional] (attribute: "lynx-group-scope") how far views with the same lynxGroupId share a webworker. "document" (default) shares it within one document, "page" also shares it between the same-origin frames of the top-level page
 * @property {InitI18nResources} initI18nResources [optional] the complete set of i18nResources that on the container side, which can be obtained synchronously by _I18nResourceTranslation
 * @property {boolean} mouseDragScroll [optional] (attribute: "mouse-drag-scroll") whether dragging with the mouse scrolls as a finger does. Not in web-core.
 * @property {(request: FallbackFontRequest) => Promise<readonly Uint8Array[]>} fallbackFonts [optional] gives fonts for text no font of the page's covers. Not in web-core.
 *
 * @event error lynx card fired an error
 * @event i18nResourceMissed i18n resource cache miss
 * @event devtoolMessage a devtool event dispatched by the background thread
 * @event fetch a {@link LynxFetchEvent} fired before the view fetches a template bundle or an asynchronously loaded background script over http(s); call `respondWith()` to provide the response
 *
 * @example
 * HTML Example
 *
 * Note that you should declare the size of the element
 *
 * ```html
 * <lynx-view-exp url="https://path/to/main.web.bundle" init-data="{}" global-props="{}" style="height:300px;width:300px">
 * </lynx-view-exp>
 * ```
 *
 * React 19 Example
 * ```jsx
 * <lynx-view-exp url={myLynxCardUrl} initData={{}} globalProps={{}} style={{height:'300px', width:'300px'}}>
 * </lynx-view-exp>
 * ```
 */
export class LynxViewElement extends HTMLElement {
  static lynxViewCount = 0;
  static tag: typeof lynxViewTag = lynxViewTag;
  static observedAttributeAsProperties: string[] = [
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
    'mouse-drag-scroll',
  ];
  /**
   * @private
   */
  static observedAttributes: string[] = LynxViewElement
    .observedAttributeAsProperties.map((nm) => nm.toLowerCase());
  #instance?: LynxViewInstance | undefined;

  #connected = false;
  #url?: string | undefined;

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
   * <lynx-view-exp is-profiling url="https://example.com/main.web.bundle"></lynx-view-exp>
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
   * Gives the fonts for the characters of a card's text that no font added
   * with `addEngineFont` and no `@font-face` of the card covers. Not in
   * web-core, whose text the browser lays out with the system's fonts; the
   * engine lays text out itself and sees none of them. A page must
   * register fonts for the text its cards show or answer here. Text that ends
   * without a font is reported to `console.error`, once per script, weight and
   * load.
   *
   * Set it before loading the view. It is called with every script one layout
   * missed at one weight, each script once per weight and load, and with
   * emoji apart (`['Zsye']`). Resolve with font files (TrueType or OpenType;
   * of a collection the first font is used), or with none. Either answer is
   * final for the request. The nested view of a card's `<frame>`, at any depth,
   * asks the same callback under a `load` of its own. The first screen does not wait for it: the text is
   * shown with the fonts at hand and laid out again when the answer arrives.
   * A rejection counts as no font, and its reason follows the message. The
   * buffers are copied, not transferred, so a page can keep an answer and give
   * the same arrays to every view.
   *
   * @defaultValue undefined; text no font covers is shown as boxes, 1 em wide each.
   * @example
   * ```ts
   * view.fallbackFonts = async ({ scripts }) =>
   *   scripts.includes('Hani') ? [new Uint8Array(await (await fetch('/fonts/han.ttf')).arrayBuffer())] : [];
   * ```
   */
  declare fallbackFonts?: (
    request: FallbackFontRequest,
  ) => Promise<readonly Uint8Array[]>;

  /**
   * @public
   * @property nativeModulesMap
   * @default {}
   * A `LynxConsoleModule` whose factory returns a Console-like object provides
   * the lexical `console` for this view's background bundles.
   */
  nativeModulesMap: NativeModulesMap | undefined;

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

  #mainThreadModules?: Record<string, string | URL> | undefined;
  /**
   * ES modules exposed synchronously through main-thread `lynx.module(name)`:
   * the URL of each by its name, relative to the document's base URL.
   *
   * `lynx.module(name)` answers the module's `default` export, or its namespace
   * object when it has none, and `undefined` for a name that is not loaded.
   *
   * This differs from web-core, whose map has the objects themselves. Here the
   * main-thread script runs in a Worker, which imports the modules: an object
   * of the page cannot be called synchronously from there. So a module has no
   * DOM. Its URL must allow a cross-origin import if it is of another origin. A
   * URL is evaluated once for the page, so the views that name it share the
   * module and its state.
   *
   * The modules set before loading the view are there for first-frame calls: the
   * card's script runs once each has been imported. Assign a new map to
   * change them later. A name that is not in it is gone at once, and a new or
   * changed URL takes effect when its import has finished. A module that
   * cannot be imported is absent, and the view fires an `error` event that
   * names it; the card runs all the same.
   *
   * @defaultValue undefined
   * @example
   * ```ts
   * view.mainThreadModules = { DeviceInfo: '/modules/device-info.js' };
   *
   * // /modules/device-info.js
   * export default {
   *   invoke(method) {
   *     if (method === 'getPlatform') return 'web';
   *     throw new Error(`Unknown method: ${method}`);
   *   },
   * };
   * ```
   */
  get mainThreadModules(): Record<string, string | URL> | undefined {
    return this.#mainThreadModules;
  }
  set mainThreadModules(val: Record<string, string | URL> | undefined) {
    this.#mainThreadModules = val;
    this.#instance?.setMainThreadModules();
  }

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

  #browserConfig?: BrowserConfig | undefined;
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
        this.#browserConfig = JSON.parse(val) as BrowserConfig;
      } catch (e) {
        console.error('Invalid browser-config', e);
      }
    } else {
      this.#browserConfig = val;
    }
  }

  #mouseDragScroll: boolean = false;
  /**
   * @public
   * @property mouseDragScroll
   * Whether dragging with the mouse scrolls as a finger does, off by default.
   * It can change while a card runs. Not in web-core.
   */
  get mouseDragScroll(): boolean {
    return this.#mouseDragScroll;
  }
  set mouseDragScroll(val: boolean) {
    if (val === this.#mouseDragScroll) return;
    this.#mouseDragScroll = val;
    if (val) {
      this.setAttribute('mouse-drag-scroll', '');
    } else {
      this.removeAttribute('mouse-drag-scroll');
    }
    this.#instance?.setMouseDragScroll(val);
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
    void this.#render();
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
    const nextGlobalProps =
      (typeof val === 'string' ? JSON.parse(val) : val) as Cloneable;
    this.#globalProps = nextGlobalProps;
    void this.#instance?.updateGlobalProps(nextGlobalProps);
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
    const nextInitData =
      (typeof val === 'string' ? JSON.parse(val) : val) as Cloneable;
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
      this.#initI18nResources = JSON.parse(val) as InitI18nResources;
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
  ): void {
    this.#instance?.updateI18nResources(data, options);
  }

  #cachedNativeModulesCall: Array<{
    args: [name: string, data: any, moduleName: string];
    resolve: (ret: unknown) => void;
  }> = [];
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
      ? Number(this.getAttribute('lynx-group-id'))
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
   * <lynx-view-exp lynx-group-id="1" lynx-group-scope="page" url="https://example.com/main.web.bundle"></lynx-view-exp>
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
  ): void {
    this.#initData = data;
    void this.#instance?.updateData(data, processorName).then(() => {
      callback?.();
    });
  }

  /**
   * @public
   * @method
   * update the `__globalProps`
   */
  updateGlobalProps(data: Cloneable): void {
    this.globalProps = data;
  }

  /**
   * @public
   * @method
   * send global events, which can be listened to using the GlobalEventEmitter
   */
  sendGlobalEvent(eventName: string, params: Cloneable[]): void {
    this.#instance?.sendGlobalEvent(eventName, params);
  }

  /**
   * @public
   * @method
   * send a devtool event to the background thread, which can be listened to
   * using `lynx.getDevtool().addEventListener()`
   */
  sendDevtoolEvent(eventName: string, data: string): void {
    this.#instance?.sendDevtoolEvent(eventName, data);
  }

  /**
   * @public
   * @method
   * send a structured-cloneable event to a background native module registered
   * in `nativeModulesMap`, which can be received via `context.setEventHandler(handler)`
   * in the module factory.
   */
  sendNativeModuleEvent(moduleName: string, data: unknown): void {
    this.#instance?.sendNativeModuleEvent(moduleName, data);
  }

  /**
   * @public
   * @method
   * reload the current page
   */
  reload(): void {
    this.removeAttribute('ssr');
    void this.#render();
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
  ): void {
    if (oldValue !== newValue) {
      switch (name) {
        case 'url':
        case 'src':
          this.url = newValue ?? undefined;
          break;
        case 'global-props':
          this.globalProps = newValue
            ? (JSON.parse(newValue) as Cloneable)
            : {};
          break;
        case 'browser-config':
          this.browserConfig = newValue
            ? (JSON.parse(newValue) as BrowserConfig)
            : undefined;
          break;
        case 'init-data':
        case 'data':
          this.initData = newValue ? (JSON.parse(newValue) as Cloneable) : {};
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
        case 'mouse-drag-scroll':
          this.mouseDragScroll = newValue !== 'false' && newValue !== null;
          break;
      }
    }
  }

  /**
   * The CSS rules web-core adds to the shadow root. This runtime does not
   * apply them: a render that finds rules here logs one warning.
   */
  public injectStyleRules?: string[];
  /** @internal */
  declare inspector?: InspectorHook;

  /**
   * The card shown now, for an inspector (`ts/cdp/`). Not in web-core, whose
   * inspector reads the page.
   *
   * @internal
   */
  get inspectedCard(): InspectedCard | undefined {
    return this.#instance?.inspectedCard;
  }

  #disposePromise?: Promise<void> | undefined;

  /**
   * @private
   */
  disconnectedCallback(): void {
    this.#connected = false;
    void this.#disposeInstance();
  }

  async #disposeInstance(): Promise<void> {
    if (this.#disposePromise) {
      return this.#disposePromise;
    }
    const dispose = async () => {
      this.shadowRoot?.querySelector('[part="page"]')?.setAttribute(
        lynxDisposedAttribute,
        '',
      );
      const oldInstance = this.#instance;
      this.#instance = undefined;
      if (oldInstance) {
        await oldInstance.dispose();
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
  async #render(): Promise<void> {
    if (!this.#rendering && this.#connected && this.#url) {
      this.#rendering = true;
      if (!this.shadowRoot) {
        this.attachShadow({ mode: 'open' });
      }

      if (this.#instance || this.#disposePromise) {
        await this.#disposeInstance();
      }
      queueMicrotask(async () => {
        if (!this.#connected) {
          this.#rendering = false;
          return;
        }
        if (this.#url) {
          if (this.injectStyleRules && this.injectStyleRules.length > 0) {
            console.warn(
              `[${lynxViewTag}] this runtime does not apply injectStyleRules`,
            );
          }
          const factory = await lynxViewInstanceFactory();
          if (!this.#connected) {
            this.#rendering = false;
            return;
          }
          const isSSR = this.hasAttribute('ssr');
          if (isSSR) {
            this.removeAttribute('ssr');
          }
          const instance = await factory({
            host: this,
            shadowRoot: this.shadowRoot!,
            url: this.#url,
            initData: this.initData,
            globalProps: this.globalProps,
            lynxGroupId: this.lynxGroupId,
            lynxGroupScope: this.lynxGroupScope,
            nativeModulesMap: this.nativeModulesMap,
            nativeModulesInitData: this.nativeModulesInitData,
            napiModulesMap: this.napiModulesMap,
            initI18nResources: this.#initI18nResources,
            transformVW: this.transformVW,
            transformVH: this.transformVH,
            transformREM: this.transformREM,
            transformSP: this.transformSP,
            mouseDragScroll: this.mouseDragScroll,
            browserConfig: this.browserConfig,
            isProfiling: this.isProfiling,
            ssr: isSSR,
          });
          if (!this.#connected) {
            this.#rendering = false;
            void instance.dispose();
            return;
          }
          this.#instance = instance;
          this.#rendering = false;
        }
      });
    }
  }

  #upgradeProperty(prop: string): void {
    if (Object.prototype.hasOwnProperty.call(this, prop)) {
      const record = this as unknown as Record<string, unknown>;
      const value = record[prop];
      delete record[prop];
      record[prop] = value;
    }
  }

  /**
   * @private
   */
  connectedCallback(): void {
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
    this.#upgradeProperty('mouseDragScroll');
    this.#upgradeProperty('mainThreadModules');
    this.#upgradeProperty('isProfiling');
    this.#upgradeProperty('lynxGroupScope');
    if (this.url) {
      this.#url = this.url;
    }
    this.#connected = true;
    void this.#render();
  }
}

if (customElements.get(LynxViewElement.tag)) {
  console.error(`[${LynxViewElement.tag}] has already been defined`);
} else {
  customElements.define(LynxViewElement.tag, LynxViewElement);
}
