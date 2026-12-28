/* tslint:disable */
/* eslint-disable */

export class Engine {
    free(): void;
    [Symbol.dispose](): void;
    addFallbackFont(key: number, alias: string, file: FontFile): void;
    adoptInjectedStyle(css: string): void;
    adoptScrolls(reports: Float64Array): boolean;
    adoptSelection(target: number | null | undefined, anchor_run: number, anchor_offset: number, focus_run: number, focus_offset: number): void;
    adoptStyleSheet(url: string): void;
    answerDispatchCall(outcome?: number | null): void;
    answerFallback(key: number): string[];
    answerFontLoad(key: number, alias: string, file: FontFile): boolean;
    attributeNames(node_id: number): string;
    beginClonedEvent(name: string, target: number, bubbles: boolean, detail: any, timestamp: number): boolean;
    beginDocumentEvent(timestamp: number): boolean | undefined;
    beginExposureEvent(name: string, target: number, timestamp: number): boolean;
    beginKeyEvent(name: string, target: number | null | undefined, key: string, code: string, repeat: boolean, alt: boolean, ctrl: boolean, meta: boolean, shift: boolean, timestamp: number): boolean;
    beginPointerEvent(name: string, target: number, bubbles: boolean, x: number, y: number, button: number, buttons: number, pointer_id: number, pointer_type: string, timestamp: number): boolean;
    beginPressEvent(name: string, target: number, bubbles: boolean, x: number, y: number, client_x: number, client_y: number, page_x: number, page_y: number, after_long_press: boolean, after_scroll: boolean, timestamp: number): boolean;
    beginSyntheticEvent(node_id: number, name: string, bubbles: boolean, composed: boolean, timestamp: number): boolean;
    beginTouchEvent(name: string, target: number, bubbles: boolean, x: number, y: number, points: Float64Array, timestamp: number): boolean;
    beginWheelEvent(name: string, target: number, bubbles: boolean, x: number, y: number, delta_x: number, delta_y: number, timestamp: number): boolean;
    bootText(pixel_ratio: number, pixel_width: number, pixel_height: number): string;
    boxModel(node_id: number): Float64Array;
    checkAnimation(_arguments: any[]): string | undefined;
    static checkFinish(duration: number, iterations: number): string | undefined;
    checkIntact(): void;
    childElementIds(node_id: number): Uint8Array;
    childIndex(node_id: number): number;
    childNodeIds(node_id: number): Float64Array;
    collectDocumentEvents(): boolean;
    connectedElementId(node_id: number): string | undefined;
    createDocument(default_display_linear: boolean, default_overflow_visible: boolean, enable_css_selector: boolean, enable_js_data_processor: boolean, enable_css_inheritance: boolean): number;
    createElement(tag: string): number;
    createInspectorSheet(css: string): number;
    createPage(): number;
    createPlaceholders(list: number, positions: Float64Array, keys: any[]): Uint8Array;
    createRawText(text: string): number;
    dropElement(node_id: number, placeholders?: Uint8Array | null): void;
    editField(field: number, version: number, seq: number, value: string, start: number, end: number, line_break: boolean, composing: boolean): Uint8Array | undefined;
    elementKind(node_id: number): string;
    endDispatch(): void;
    failFontLoad(key: number): void;
    flush(): Uint8Array | undefined;
    focusField(field: number, focused: boolean): Uint8Array | undefined;
    followHover(over?: number | null): void;
    followPress(name: string, pointer_id: number, button: number, target?: number | null): void;
    getAttribute(node_id: number, name: string): string | undefined;
    getComputedStyleMap(node_id: number, properties: string, resolved: number): string;
    hasStyleSheet(url: string): boolean;
    insertBefore(parent: number, child: number, reference?: number | null): void;
    inspectorSheetRule(sheet: number, index: number): string[] | undefined;
    installContainer(url: string, config?: string | null, style_info?: Uint8Array | null, custom_sections_style_info?: Uint8Array | null, lepus_code?: Uint8Array | null, custom_sections?: Uint8Array | null): boolean;
    invokeElementMethod(node_id: number, method: string, params: string): any;
    laidOutRect(node_id: number): string;
    listenerClosed(node_id: number, name: string): void;
    listenerErrorStop(immediate: boolean): void;
    listenerOpened(node_id: number, name: string, kinds: number): void;
    loadBundle(url: string, config?: string | null, style_info?: Uint8Array | null, custom_sections_style_info?: Uint8Array | null, lepus_code?: Uint8Array | null, custom_sections?: Uint8Array | null): void;
    mainThreadBody(url: string): string | undefined;
    matchedStyles(node_id: number): string[] | undefined;
    constructor(width: number, height: number, snap_ratio: number, auto_height: boolean);
    nextAutoplay(): number | undefined;
    nextDispatchCall(): any[] | undefined;
    nextTick(): number | undefined;
    nodeOf(wire_id: number): number | undefined;
    nodeText(node_id: number): string | undefined;
    nodeType(node_id: number): number;
    numberElement(member: string, node_id: number): number;
    parentNode(node_id: number): number | undefined;
    pictureFailed(source: string): void;
    pictureLoaded(source: string, width: number, height: number): void;
    pictureReady(source: string): void;
    pointerDown(target: number, pointer_id: number, pointer_type: string, x: number, y: number, timestamp: number, prevented: boolean): number;
    pointerEnd(pointer_id: number, timestamp: number, cancelled: boolean): void;
    pointerMove(pointer_id: number, x: number, y: number, timestamp: number, prevented: boolean): number;
    queryElementIds(root: number, selector: string, first_only: number, include_root: number): Uint8Array;
    registerFont(alias: string, file: FontFile): number;
    releaseElement(node_id: number): void;
    removeAttribute(node_id: number, name: string): void;
    removeElement(child: number): void;
    removeInspectorSheet(sheet: number): void;
    replaceElement(new_element: number, old_element: number): void;
    replaceElements(parent: number | null | undefined, new_ids: Uint8Array, old_ids: Uint8Array): number | undefined;
    replaceEntrySheet(style_info: Uint8Array): void;
    replaceInspectorSheet(sheet: number, css: string): void;
    resize(width: number, height: number, snap_ratio: number, auto_height: boolean): Uint8Array | undefined;
    runAutoplays(): void;
    scrollRelevanceSpan(scroller: number, child: number): string;
    selectInField(field: number, version: number, seen: number, start: number, end: number): Uint8Array | undefined;
    setAttribute(node_id: number, name: string, value: string): void;
    setBaseUrl(url: string): void;
    setCssIds(ids: Uint8Array, css_id: number): void;
    setFrameHeight(frame: number, height: number): Uint8Array | undefined;
    setInlineStyleProperty(node_id: number, name: string, value: string): void;
    setInlineStyles(node_id: number, declarations: string[]): void;
    setMouseDragScrolls(scrolls: boolean): void;
    setProgressTimelines(scroll: boolean, view: boolean): void;
    shadowHost(node_id: number): number | undefined;
    shadowRoot(node_id: number): number | undefined;
    supportsStyleProperty(name: string): boolean;
    swapElement(a: number, b: number): void;
    syncClock(now: number): void;
    tagName(node_id: number): string;
    takeFallbackRequests(): any[];
    takeFontLoads(): any[];
    tick(now: number, input_now: number): Uint8Array | undefined;
    wantsFrame(): boolean;
    wheel(target: number, delta_x: number, delta_y: number, delta_mode: number, timestamp: number, prevented: boolean): boolean;
    wireId(node_id: number): number | undefined;
}

export class FontFile {
    free(): void;
    [Symbol.dispose](): void;
    static missingAlias(): string;
    static missingBytes(): Uint8Array;
    constructor(bytes: Uint8Array);
}

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_engine_free: (a: number, b: number) => void;
    readonly __wbg_fontfile_free: (a: number, b: number) => void;
    readonly engine_addFallbackFont: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly engine_adoptInjectedStyle: (a: number, b: number, c: number) => void;
    readonly engine_adoptScrolls: (a: number, b: number, c: number) => number;
    readonly engine_adoptSelection: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly engine_adoptStyleSheet: (a: number, b: number, c: number) => [number, number];
    readonly engine_answerDispatchCall: (a: number, b: number, c: number) => void;
    readonly engine_answerFallback: (a: number, b: number) => [number, number];
    readonly engine_answerFontLoad: (a: number, b: number, c: number, d: number, e: number) => number;
    readonly engine_attributeNames: (a: number, b: number) => [number, number, number, number];
    readonly engine_beginClonedEvent: (a: number, b: number, c: number, d: number, e: number, f: any, g: number) => number;
    readonly engine_beginDocumentEvent: (a: number, b: number) => number;
    readonly engine_beginExposureEvent: (a: number, b: number, c: number, d: number, e: number) => number;
    readonly engine_beginKeyEvent: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number) => number;
    readonly engine_beginPointerEvent: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number) => number;
    readonly engine_beginPressEvent: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number) => number;
    readonly engine_beginSyntheticEvent: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number];
    readonly engine_beginTouchEvent: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => number;
    readonly engine_beginWheelEvent: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => number;
    readonly engine_bootText: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly engine_boxModel: (a: number, b: number) => [number, number, number, number];
    readonly engine_checkAnimation: (a: number, b: number, c: number) => [number, number, number, number];
    readonly engine_checkFinish: (a: number, b: number) => [number, number];
    readonly engine_checkIntact: (a: number) => void;
    readonly engine_childElementIds: (a: number, b: number) => [number, number, number, number];
    readonly engine_childIndex: (a: number, b: number) => [number, number, number];
    readonly engine_childNodeIds: (a: number, b: number) => [number, number, number, number];
    readonly engine_collectDocumentEvents: (a: number) => number;
    readonly engine_connectedElementId: (a: number, b: number) => [number, number, number, number];
    readonly engine_createDocument: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number];
    readonly engine_createElement: (a: number, b: number, c: number) => number;
    readonly engine_createInspectorSheet: (a: number, b: number, c: number) => [number, number, number];
    readonly engine_createPage: (a: number) => number;
    readonly engine_createPlaceholders: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
    readonly engine_createRawText: (a: number, b: number, c: number) => number;
    readonly engine_dropElement: (a: number, b: number, c: number, d: number) => [number, number];
    readonly engine_editField: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => [number, number];
    readonly engine_elementKind: (a: number, b: number) => [number, number, number, number];
    readonly engine_endDispatch: (a: number) => void;
    readonly engine_failFontLoad: (a: number, b: number) => void;
    readonly engine_flush: (a: number) => [number, number];
    readonly engine_focusField: (a: number, b: number, c: number) => [number, number];
    readonly engine_followHover: (a: number, b: number) => void;
    readonly engine_followPress: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly engine_getAttribute: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly engine_getComputedStyleMap: (a: number, b: number, c: number, d: number, e: number) => [number, number, number, number];
    readonly engine_hasStyleSheet: (a: number, b: number, c: number) => number;
    readonly engine_insertBefore: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly engine_inspectorSheetRule: (a: number, b: number, c: number) => [number, number, number, number];
    readonly engine_installContainer: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number) => [number, number, number];
    readonly engine_invokeElementMethod: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number];
    readonly engine_laidOutRect: (a: number, b: number) => [number, number, number, number];
    readonly engine_listenerClosed: (a: number, b: number, c: number, d: number) => [number, number];
    readonly engine_listenerErrorStop: (a: number, b: number) => void;
    readonly engine_listenerOpened: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly engine_loadBundle: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number) => [number, number];
    readonly engine_mainThreadBody: (a: number, b: number, c: number) => [number, number];
    readonly engine_matchedStyles: (a: number, b: number) => [number, number, number, number];
    readonly engine_new: (a: number, b: number, c: number, d: number) => number;
    readonly engine_nextAutoplay: (a: number) => [number, number];
    readonly engine_nextDispatchCall: (a: number) => [number, number];
    readonly engine_nextTick: (a: number) => [number, number];
    readonly engine_nodeOf: (a: number, b: number) => [number, number];
    readonly engine_nodeText: (a: number, b: number) => [number, number, number, number];
    readonly engine_nodeType: (a: number, b: number) => [number, number, number];
    readonly engine_numberElement: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly engine_parentNode: (a: number, b: number) => [number, number, number, number];
    readonly engine_pictureFailed: (a: number, b: number, c: number) => void;
    readonly engine_pictureLoaded: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly engine_pictureReady: (a: number, b: number, c: number) => void;
    readonly engine_pointerDown: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => number;
    readonly engine_pointerEnd: (a: number, b: number, c: number, d: number) => void;
    readonly engine_pointerMove: (a: number, b: number, c: number, d: number, e: number, f: number) => number;
    readonly engine_queryElementIds: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
    readonly engine_registerFont: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly engine_releaseElement: (a: number, b: number) => [number, number];
    readonly engine_removeAttribute: (a: number, b: number, c: number, d: number) => [number, number];
    readonly engine_removeElement: (a: number, b: number) => [number, number];
    readonly engine_removeInspectorSheet: (a: number, b: number) => [number, number];
    readonly engine_replaceElement: (a: number, b: number, c: number) => [number, number];
    readonly engine_replaceElements: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number, number];
    readonly engine_replaceEntrySheet: (a: number, b: number, c: number) => [number, number];
    readonly engine_replaceInspectorSheet: (a: number, b: number, c: number, d: number) => [number, number];
    readonly engine_resize: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly engine_runAutoplays: (a: number) => void;
    readonly engine_scrollRelevanceSpan: (a: number, b: number, c: number) => [number, number, number, number];
    readonly engine_selectInField: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly engine_setAttribute: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly engine_setBaseUrl: (a: number, b: number, c: number) => [number, number];
    readonly engine_setCssIds: (a: number, b: number, c: number, d: number) => [number, number];
    readonly engine_setFrameHeight: (a: number, b: number, c: number) => [number, number];
    readonly engine_setInlineStyleProperty: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly engine_setInlineStyles: (a: number, b: number, c: number, d: number) => [number, number];
    readonly engine_setMouseDragScrolls: (a: number, b: number) => void;
    readonly engine_setProgressTimelines: (a: number, b: number, c: number) => void;
    readonly engine_shadowHost: (a: number, b: number) => [number, number, number, number];
    readonly engine_shadowRoot: (a: number, b: number) => [number, number, number, number];
    readonly engine_supportsStyleProperty: (a: number, b: number, c: number) => number;
    readonly engine_swapElement: (a: number, b: number, c: number) => [number, number];
    readonly engine_syncClock: (a: number, b: number) => void;
    readonly engine_tagName: (a: number, b: number) => [number, number, number, number];
    readonly engine_takeFallbackRequests: (a: number) => [number, number];
    readonly engine_takeFontLoads: (a: number) => [number, number];
    readonly engine_tick: (a: number, b: number, c: number) => [number, number];
    readonly engine_wantsFrame: (a: number) => number;
    readonly engine_wheel: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => number;
    readonly engine_wireId: (a: number, b: number) => [number, number, number];
    readonly fontfile_missingAlias: () => [number, number];
    readonly fontfile_missingBytes: () => [number, number];
    readonly fontfile_new: (a: number, b: number) => number;
    readonly Servo_NumericType_MatchesAngle: (a: number) => number;
    readonly Servo_NumericType_MatchesLength: (a: number) => number;
    readonly Servo_NumericType_MatchesLengthPercentage: (a: number) => number;
    readonly Servo_NumericType_MatchesNumber: (a: number) => number;
    readonly Servo_NumericType_MatchesPercentage: (a: number) => number;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __externref_drop_slice: (a: number, b: number) => void;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
