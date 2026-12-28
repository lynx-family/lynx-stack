// Copyright 2023 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

export const lynxUniqueIdAttribute = /*#__PURE__*/ 'l-uid' as const;

export const cssIdAttribute = /*#__PURE__*/ 'l-css-id' as const;

export const lynxEntryNameAttribute = /*#__PURE__*/ 'l-e-name' as const;

export const lynxDisposedAttribute = /*#__PURE__*/ 'l-disposed' as const;

export const lynxElementTemplateMarkerAttribute =
  /*#__PURE__*/ 'l-template' as const;

export const lynxPartIdAttribute = /*#__PURE__*/ 'dirtyID' as const;

export const lynxDefaultDisplayLinearAttribute = /*#__PURE__*/
  'lynx-default-display-linear' as const;

export const lynxEnableCSSInheritanceAttribute = /*#__PURE__*/
  'lynx-enable-css-inheritance' as const;

export const lynxDefaultOverflowVisibleAttribute /*#__PURE__*/ =
  'lynx-default-overflow-visible' as const;

export const LYNX_TIMING_FLAG_ATTRIBUTE =
  /*#__PURE__*/ '__lynx_timing_flag' as const;

/**
 * Sent instead of a start message to stop a shared background worker, which
 * pages cannot terminate.
 */
export const closeSharedWorkerMessage = 'close' as const;

export const i18nResourceMissedEventName = 'i18nResourceMissed' as const;

/**
 * Message event types the engine dispatches onto the Engine context proxy
 * returned by `lynx.getEngine()`.
 *
 * Mirrors the `kMessageEventType*` constants in
 * `core/runtime/js/runtime_constant.h` of the Lynx engine.
 */
export const EngineMessageEventType = /*#__PURE__*/ {
  RenderPage: '__RenderPage',
  UpdatePage: '__UpdatePage',
  UpdateGlobalProps: '__UpdateGlobalProps',
} as const;

export const destroyLifetimeEvent = '__DestroyLifetime' as const;

export const uniqueIdSymbol = /*#__PURE__*/ Symbol('uniqueId');

export const systemInfoBase = /*#__PURE__*/ {
  platform: 'web',
  lynxSdkVersion: '3.0',
} as Record<string, string | number>;

export const W3cEventNameToLynx: Record<string, string> = /*#__PURE__*/ {
  click: 'tap',
  lynxscroll: 'scroll',
  lynxscrollend: 'scrollend',
  overlaytouch: 'touch',
  lynxfocus: 'focus',
  lynxblur: 'blur',
  lynxinput: 'input',
};

export const LynxEventNameToW3cCommon: Record<string, string> =
  /*#__PURE__*/ Object.fromEntries(
    Object.entries(W3cEventNameToLynx).map(([k, v]) => [v, k]),
  );

/** The `Accept` header of a template bundle request. */
export const templateAcceptHeader =
  'application/octet-stream, application/json' as const;
export const MagicHeader0 = /*#__PURE__*/ 0x41524453; // 'SDRA'
export const MagicHeader1 = /*#__PURE__*/ 0x464F5257; // 'WROF'

/** The label of each section in a web bundle. */
export const TemplateSectionLabel = /*#__PURE__*/ {
  Manifest: 1,
  StyleInfo: 2,
  LepusCode: 3,
  CustomSections: 4,
  ElementTemplates: 5,
  Configurations: 6,
  CustomSectionsStyleInfo: 7,
} as const;
/** The label of a section in a web bundle. */
export type TemplateSectionLabel =
  typeof TemplateSectionLabel[keyof typeof TemplateSectionLabel];

/**
 * const enum will be shakedown in Typescript Compiler
 */
export const enum ErrorCode {
  SUCCESS = 0,
  UNKNOWN = 1,
  NODE_NOT_FOUND = 2,
  METHOD_NOT_FOUND = 3,
  PARAM_INVALID = 4,
  SELECTOR_NOT_SUPPORTED = 5,
  NO_UI_FOR_NODE = 6,
}

export const LYNX_TAG_TO_HTML_TAG_MAP: Record<string, string> =
  /*#__PURE__*/ Object.freeze(
    Object.assign(Object.create(null), {
      'view': 'x-view',
      'text': 'x-text',
      'image': 'x-image',
      'raw-text': 'raw-text',
      'scroll-view': 'x-scroll-view',
      'wrapper': 'lynx-wrapper',
      'list': 'x-list',
      'page': 'div',
      'input': 'x-input',
      'x-input-ng': 'x-input',
      'textarea': 'x-textarea',
      'x-textarea-ng': 'x-textarea',
      'viewpager': 'x-viewpager-ng',
      'viewpager-item': 'x-viewpager-item-ng',
      'webview': 'x-webview',
      'overlay': 'x-overlay-ng',
      'refresh': 'x-refresh-view',
      'refresh-header': 'x-refresh-header',
      'blur-view': 'x-blur-view',
      'scroll-coordinator': 'x-foldview-ng',
      'scroll-coordinator-header': 'x-foldview-header-ng',
      'scroll-coordinator-slot': 'x-foldview-slot-ng',
      'scroll-coordinator-slot-drag': 'x-foldview-slot-drag-ng',
      'scroll-coordinator-toolbar': 'x-foldview-toolbar-ng',
      'svg': 'x-svg',
      'frame': 'lynx-view',
    }),
  );

export const HTML_TAG_TO_LYNX_TAG_MAP: Record<string, string> =
  /*#__PURE__*/ Object.freeze(
    Object.assign(
      Object.create(null),
      Object.fromEntries(
        Object.entries(LYNX_TAG_TO_HTML_TAG_MAP).map(([k, v]) => [v, k]),
      ),
      // Keep canonical Lynx-facing names deterministic when aliases share the
      // same HTML custom element. SSR uses this map to match CSR behavior.
      {
        'x-input': 'x-input-ng',
        'x-textarea': 'textarea',
        'x-viewpager-ng': 'x-viewpager-ng',
        'x-viewpager-item-ng': 'x-viewpager-item-ng',
        'x-webview': 'x-webview',
        'x-overlay-ng': 'x-overlay-ng',
        'x-refresh-view': 'x-refresh-view',
        'x-refresh-header': 'x-refresh-header',
        'x-blur-view': 'x-blur-view',
        'x-foldview-ng': 'x-foldview-ng',
        'x-foldview-header-ng': 'x-foldview-header-ng',
        'x-foldview-slot-ng': 'x-foldview-slot-ng',
        'x-foldview-slot-drag-ng': 'x-foldview-slot-drag-ng',
        'x-foldview-toolbar-ng': 'x-foldview-toolbar-ng',
      },
    ),
  );

/**
 * also see packages/web-platform/web-core/src/constants.rs
 */
export const LYNX_TAG_TO_DYNAMIC_LOAD_TAG_ID: Record<string, number> =
  /*#__PURE__*/ Object
    .freeze(
      Object.assign(Object.create(null), {
        'list': 0,
        'x-swiper': 1,
        'x-input': 2,
        'x-input-ng': 2,
        'input': 2,
        'x-textarea': 3,
        'x-audio-tt': 4,
        'x-foldview-ng': 5,
        'x-foldview-header-ng': 5,
        'x-foldview-slot-drag-ng': 5,
        'x-foldview-slot-ng': 5,
        'x-foldview-toolbar-ng': 5,
        'x-refresh-view': 6,
        'x-refresh-header': 6,
        'x-refresh-footer': 6,
        'x-overlay-ng': 7,
        'x-viewpager-ng': 8,
        'x-viewpager-item-ng': 8,
      }),
    );

export const scrollContainerDom = Symbol.for('lynx-scroll-container-dom');

export const loadUnknownElementEventName = 'loadUnknownElement';

export const enum IdentifierType {
  ID_SELECTOR, // css selector
  /**
   * @deprecated
   */
  REF_ID,
  UNIQUE_ID, // element_id
}

export const enum AnimationOperation {
  START = 0,
  PLAY,
  PAUSE,
  CANCEL,
  FINISH,
}
