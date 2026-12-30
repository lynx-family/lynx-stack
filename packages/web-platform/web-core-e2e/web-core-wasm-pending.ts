// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The tests of the project `web-core-wasm` that cannot pass yet, by reason.
// `fixtures.ts` reads the list. A test is taken off it when it can pass; the test
// is not edited for it. A key that names no test, or that is listed twice, fails
// `tests/web-core-wasm-pending.spec.ts`.
//
// The reasons:
//
// - `background thread`: the test needs the card's background script, which is
//   not run yet. It is skipped.
// - `expected image not committed`: the test passes without its images. One of
//   them is listed in `accepted-differences.ts`, and the image of this runtime
//   is written on Linux and not committed yet. On CI the test runs, writes the
//   missing images and is expected to fail; once they are committed it passes,
//   which fails the run until the test is taken off the list. Elsewhere it is
//   skipped.
// - `not ruled`: this runtime differs from web-core, and it is not decided which
//   of the two is right. The second string says what differs. It is skipped.

export interface Pending {
  reason:
    | 'background thread'
    | 'expected image not committed'
    | 'not ruled';
  observed?: string;
}

/** The key of a test: its file, its describe titles and its title. */
export const pendingKey = (titlePath: readonly string[]): string =>
  titlePath.join(' › ').replace(/^tests\//, '');

const BACKGROUND_THREAD: readonly string[] = [
  'lynx-group-scope.spec.ts › lynx-group-scope › disposing a card releases its NAPI loader in a group worker',
  'lynx-group-scope.spec.ts › lynx-group-scope › document does not share a worker between frames',
  'lynx-group-scope.spec.ts › lynx-group-scope › page, with a same-origin page › destroys the card of a frame that navigates away',
  'lynx-group-scope.spec.ts › lynx-group-scope › page, with a same-origin page › shares a worker between frames',
  'lynx-group-scope.spec.ts › lynx-group-scope › page, with a same-origin page › the worker outlives its first frame and stops with its last',
  'lynx-group-scope.spec.ts › lynx-group-scope › page, without a same-origin page › does not share a worker with another tab',
  'lynx-group-scope.spec.ts › lynx-group-scope › page, without a same-origin page › on a desktop page › shares a worker between frames embedded by another site',
  'lynx-group-scope.spec.ts › lynx-group-scope › page, without a same-origin page › shares a worker below a frame of another site',
  'lynx-group-scope.spec.ts › lynx-group-scope › page, without a same-origin page › shares a worker between credentialless frames',
  'lynx-group-scope.spec.ts › lynx-group-scope › page, without a same-origin page › supports requestAnimationFrame',
  'lynx-group-scope.spec.ts › lynx-group-scope › page, without a same-origin page › the worker outlives its first frame and stops with its last',
  'lynx-group-scope.spec.ts › lynx-group-scope › page, without a same-origin page › warns and uses the document inside a shadow root',
  'lynx-group-scope.spec.ts › lynx-group-scope › page, without a same-origin page › warns and uses the document without SharedWorker support',
  'reactlynx.spec.ts › reactlynx3 tests › CSS inheritance › config-css-inheritance-default',
  'reactlynx.spec.ts › reactlynx3 tests › CSS inheritance › config-css-inheritance-false',
  'reactlynx.spec.ts › reactlynx3 tests › CSS inheritance › config-css-inheritance-true',
  'reactlynx.spec.ts › reactlynx3 tests › apis › api-SelectorQuery',
  'reactlynx.spec.ts › reactlynx3 tests › apis › api-SystemInfo',
  'reactlynx.spec.ts › reactlynx3 tests › apis › api-SystemInfo-height-width',
  'reactlynx.spec.ts › reactlynx3 tests › apis › api-animate',
  'reactlynx.spec.ts › reactlynx3 tests › apis › api-animation-event',
  'reactlynx.spec.ts › reactlynx3 tests › apis › api-bindlauoutchange',
  'reactlynx.spec.ts › reactlynx3 tests › apis › api-bindlayoutchange-lynx-view-relative',
  'reactlynx.spec.ts › reactlynx3 tests › apis › api-bindlayoutchange-lynx-view-relative-transformed',
  'reactlynx.spec.ts › reactlynx3 tests › apis › api-bindtap-lynx-view-relative',
  'reactlynx.spec.ts › reactlynx3 tests › apis › api-boundingclientrect-lynx-view-relative',
  'reactlynx.spec.ts › reactlynx3 tests › apis › api-devtool-event',
  'reactlynx.spec.ts › reactlynx3 tests › apis › api-dispose',
  'reactlynx.spec.ts › reactlynx3 tests › apis › api-error-bts',
  'reactlynx.spec.ts › reactlynx3 tests › apis › api-exposure › api-exposure-area',
  'reactlynx.spec.ts › reactlynx3 tests › apis › api-exposure › api-exposure-basic',
  'reactlynx.spec.ts › reactlynx3 tests › apis › api-exposure › api-exposure-change-exposure-id',
  'reactlynx.spec.ts › reactlynx3 tests › apis › api-exposure › api-exposure-custom-event-handler',
  'reactlynx.spec.ts › reactlynx3 tests › apis › api-exposure › api-exposure-dynamic-screen-margin',
  'reactlynx.spec.ts › reactlynx3 tests › apis › api-exposure › api-exposure-dynamic-ui-margin',
  'reactlynx.spec.ts › reactlynx3 tests › apis › api-exposure › api-exposure-no-fake-disappear',
  'reactlynx.spec.ts › reactlynx3 tests › apis › api-exposure › api-exposure-stop-events-has-complex-dataset',
  'reactlynx.spec.ts › reactlynx3 tests › apis › api-exposure › api-exposure-stop-events-has-dataset',
  'reactlynx.spec.ts › reactlynx3 tests › apis › api-exposure › api-exposure-stop-exposure',
  'reactlynx.spec.ts › reactlynx3 tests › apis › api-get-fields',
  'reactlynx.spec.ts › reactlynx3 tests › apis › api-get-path-info',
  'reactlynx.spec.ts › reactlynx3 tests › apis › api-getJSModule',
  'reactlynx.spec.ts › reactlynx3 tests › apis › api-global-disallowed-vars',
  'reactlynx.spec.ts › reactlynx3 tests › apis › api-globalThis',
  'reactlynx.spec.ts › reactlynx3 tests › apis › api-invoke-fail',
  'reactlynx.spec.ts › reactlynx3 tests › apis › api-invoke-success',
  'reactlynx.spec.ts › reactlynx3 tests › apis › api-nativemodules-bridge-call',
  'reactlynx.spec.ts › reactlynx3 tests › apis › api-nativemodules-call',
  'reactlynx.spec.ts › reactlynx3 tests › apis › api-nativemodules-call-delay',
  'reactlynx.spec.ts › reactlynx3 tests › apis › api-queueMicrotask',
  'reactlynx.spec.ts › reactlynx3 tests › apis › api-report-error',
  'reactlynx.spec.ts › reactlynx3 tests › apis › api-requestAnimationFrame',
  'reactlynx.spec.ts › reactlynx3 tests › apis › api-sendGlobalEvent',
  'reactlynx.spec.ts › reactlynx3 tests › apis › api-set-release-bts',
  'reactlynx.spec.ts › reactlynx3 tests › apis › api-setSharedData',
  'reactlynx.spec.ts › reactlynx3 tests › apis › api-shared-context',
  'reactlynx.spec.ts › reactlynx3 tests › apis › api-updateData',
  'reactlynx.spec.ts › reactlynx3 tests › apis › api-updateData-processData',
  'reactlynx.spec.ts › reactlynx3 tests › apis › api-updateData-processData-not-default',
  'reactlynx.spec.ts › reactlynx3 tests › apis › api-updateGlobalProps',
  'reactlynx.spec.ts › reactlynx3 tests › basic › api-createLynxView-browserConfig',
  'reactlynx.spec.ts › reactlynx3 tests › basic › api-frame-bindload',
  'reactlynx.spec.ts › reactlynx3 tests › basic › api-frame-data-update',
  'reactlynx.spec.ts › reactlynx3 tests › basic › basic-bindmouse',
  'reactlynx.spec.ts › reactlynx3 tests › basic › basic-bindtap',
  'reactlynx.spec.ts › reactlynx3 tests › basic › basic-bindtap-detail',
  'reactlynx.spec.ts › reactlynx3 tests › basic › basic-bindtap-simultaneous',
  'reactlynx.spec.ts › reactlynx3 tests › basic › basic-bindwheel-view',
  'reactlynx.spec.ts › reactlynx3 tests › basic › basic-element-x-webview-bindmessage',
  'reactlynx.spec.ts › reactlynx3 tests › basic › basic-event-bubble-dataset',
  'reactlynx.spec.ts › reactlynx3 tests › basic › basic-event-child-trigger',
  'reactlynx.spec.ts › reactlynx3 tests › basic › basic-event-dataset',
  'reactlynx.spec.ts › reactlynx3 tests › basic › basic-event-target-id',
  'reactlynx.spec.ts › reactlynx3 tests › basic › basic-event-target-trigger',
  'reactlynx.spec.ts › reactlynx3 tests › basic › basic-global-bind',
  'reactlynx.spec.ts › reactlynx3 tests › basic › basic-global-bindkeydown',
  'reactlynx.spec.ts › reactlynx3 tests › basic › basic-global-bindkeydown-code',
  'reactlynx.spec.ts › reactlynx3 tests › basic › basic-global-bindkeydown-key',
  'reactlynx.spec.ts › reactlynx3 tests › basic › basic-global-bindkeydown-shift',
  'reactlynx.spec.ts › reactlynx3 tests › basic › basic-global-bindkeyup',
  'reactlynx.spec.ts › reactlynx3 tests › basic › basic-lazy-component',
  'reactlynx.spec.ts › reactlynx3 tests › basic › basic-lazy-component-css',
  'reactlynx.spec.ts › reactlynx3 tests › basic › basic-lazy-component-css-blank',
  'reactlynx.spec.ts › reactlynx3 tests › basic › basic-lazy-component-css-multi',
  'reactlynx.spec.ts › reactlynx3 tests › basic › basic-lazy-component-css-selector-false-remove-css-and-style-collapsed',
  'reactlynx.spec.ts › reactlynx3 tests › basic › basic-lazy-component-effect',
  'reactlynx.spec.ts › reactlynx3 tests › basic › basic-lazy-component-mts-bindtap',
  'reactlynx.spec.ts › reactlynx3 tests › basic › basic-lazy-component-multi',
  'reactlynx.spec.ts › reactlynx3 tests › basic › basic-lazy-component-multi-import',
  'reactlynx.spec.ts › reactlynx3 tests › basic › basic-lazy-component-relative-path',
  'reactlynx.spec.ts › reactlynx3 tests › basic › basic-lazy-component-when-need-with-itself',
  'reactlynx.spec.ts › reactlynx3 tests › basic › basic-lazy-component-when-needed',
  'reactlynx.spec.ts › reactlynx3 tests › basic › basic-lynx-reload',
  'reactlynx.spec.ts › reactlynx3 tests › basic › basic-mts-bindtouchstart',
  'reactlynx.spec.ts › reactlynx3 tests › basic › basic-mts-run-on-background',
  'reactlynx.spec.ts › reactlynx3 tests › basic › basic-mts-run-on-main-thread',
  'reactlynx.spec.ts › reactlynx3 tests › basic › basic-page-container-layout',
  'reactlynx.spec.ts › reactlynx3 tests › basic › basic-page-event',
  'reactlynx.spec.ts › reactlynx3 tests › basic › basic-reload',
  'reactlynx.spec.ts › reactlynx3 tests › basic › basic-replaceelement',
  'reactlynx.spec.ts › reactlynx3 tests › basic › basic-setsate-with-cb',
  'reactlynx.spec.ts › reactlynx3 tests › basic › basic-setstate-in-constructor',
  'reactlynx.spec.ts › reactlynx3 tests › basic › basic-style-remove',
  'reactlynx.spec.ts › reactlynx3 tests › basic › basic-style-remove-one-property',
  'reactlynx.spec.ts › reactlynx3 tests › basic › basic-useeffect-hydrate',
  'reactlynx.spec.ts › reactlynx3 tests › configs › config-css-selector-false-inline-css-change-same-time',
  'reactlynx.spec.ts › reactlynx3 tests › configs › config-css-selector-false-remove-css-and-style-collapsed',
  'reactlynx.spec.ts › reactlynx3 tests › configs › config-mode-dev-with-all-in-one',
  'reactlynx.spec.ts › reactlynx3 tests › configs › config-splitchunk-split-by-experience',
  'reactlynx.spec.ts › reactlynx3 tests › configs › config-splitchunk-split-by-module',
  'reactlynx.spec.ts › reactlynx3 tests › elements › image › basic-element-image-support-tap-event',
  'reactlynx.spec.ts › reactlynx3 tests › elements › list › basic-element-list-basic',
  'reactlynx.spec.ts › reactlynx3 tests › elements › list › basic-element-list-basic-size',
  'reactlynx.spec.ts › reactlynx3 tests › elements › list › basic-element-list-bindwheel',
  'reactlynx.spec.ts › reactlynx3 tests › elements › list › basic-element-list-remove-action',
  'reactlynx.spec.ts › reactlynx3 tests › elements › list › basic-element-list-scroll-to-position',
  'reactlynx.spec.ts › reactlynx3 tests › elements › scroll-view › basic-element-scroll-view-event-scroll',
  'reactlynx.spec.ts › reactlynx3 tests › elements › scroll-view › basic-element-scroll-view-event-scrollend',
  'reactlynx.spec.ts › reactlynx3 tests › elements › scroll-view › basic-element-scroll-view-event-scrolltolower',
  'reactlynx.spec.ts › reactlynx3 tests › elements › scroll-view › basic-element-scroll-view-event-scrolltoupper',
  'reactlynx.spec.ts › reactlynx3 tests › elements › scroll-view › basic-element-scroll-view-scrollable',
  'reactlynx.spec.ts › reactlynx3 tests › elements › svg › basic-element-svg-bindload',
  'reactlynx.spec.ts › reactlynx3 tests › elements › text › basic-element-text-bindlayout',
  'reactlynx.spec.ts › reactlynx3 tests › elements › text › basic-element-text-bindselectionchange',
  'reactlynx.spec.ts › reactlynx3 tests › elements › text › basic-element-text-dynamic-text-style-update',
  'reactlynx.spec.ts › reactlynx3 tests › elements › text › basic-element-text-maxline-with-setData',
  'reactlynx.spec.ts › reactlynx3 tests › elements › text › basic-element-text-set-native-props-text',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-foldview-ng › basic-element-x-foldview-ng-method-setFoldExpanded',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-foldview-ng › basic-element-x-foldview-ng-method-setFoldExpanded-overflow',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-input › basic-element-input-bindinput',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-input › basic-element-x-input-bindconfirm',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-input › basic-element-x-input-bindfocus',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-input › basic-element-x-input-bindinput',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-input › basic-element-x-input-bindselection',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-input › basic-element-x-input-focus',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-input › basic-element-x-input-getValue',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-input › basic-element-x-input-input-filter',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-input › basic-element-x-input-ng-bindinput',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-overlay-ng › basic-element-x-overlay-ng-counter-test2-could-show-all',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-overlay-ng › basic-element-x-overlay-ng-counter-test2-event-correct',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-overlay-ng › basic-element-x-overlay-ng-demo',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-overlay-ng › basic-element-x-overlay-ng-playground-test-1',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-overlay-ng › basic-element-x-overlay-ng-playground-test-2',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-overlay-ng › basic-element-x-overlay-ng-playground-test-3',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-overlay-ng › basic-element-x-overlay-ng-playground-test-4-has-backdrop',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-refresh-view › basic-element-x-refresh-view-demo',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-swiper › basic-element-x-swiper-autoplay',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-swiper › basic-element-x-swiper-bindchange',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-swiper › basic-element-x-swiper-bindscrollend',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-swiper › basic-element-x-swiper-bindscrollstart',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-swiper › basic-element-x-swiper-circular-carousel',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-swiper › basic-element-x-swiper-circular-carry',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-swiper › basic-element-x-swiper-circular-coverflow',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-swiper › basic-element-x-swiper-circular-flat-coverflow',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-swiper › basic-element-x-swiper-circular-normal',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-swiper › basic-element-x-swiper-current',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-swiper › basic-element-x-swiper-duration',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-swiper › basic-element-x-swiper-interval',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-swiper › basic-element-x-swiper-method-scroll-to',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-swiper › basic-element-x-swiper-mode-carousel',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-swiper › basic-element-x-swiper-mode-coverflow',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-swiper › basic-element-x-swiper-mode-flat-coverflow',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-swiper › basic-element-x-swiper-mode-normal',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-swiper › basic-element-x-swiper-page-margin',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-swiper › basic-element-x-swiper-swiper-dynamic',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-swiper › basic-element-x-swiper-vertical',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-textarea › basic-element-x-textarea-bindinput',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-textarea › basic-element-x-textarea-bindselection',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-textarea › basic-element-x-textarea-getValue',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-textarea › basic-element-x-textarea-input-filter',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-viewpager-ng › basic-element-x-viewpager-ng-bindchange',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-viewpager-ng › basic-element-x-viewpager-ng-bindchange-select-tab',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-viewpager-ng › basic-element-x-viewpager-ng-bindoffsetchange',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-viewpager-ng › basic-element-x-viewpager-ng-exposure',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-viewpager-ng › basic-element-x-viewpager-ng-method-selecttab',
  'reactlynx.spec.ts › reactlynx3 tests › external-bundle › async-external-env',
  'reactlynx.spec.ts › reactlynx3 tests › external-bundle › external-empty-first-screen',
];

const EXPECTED_IMAGE_NOT_COMMITTED: readonly string[] = [
  'reactlynx.spec.ts › reactlynx3 tests › elements › text › basic-element-text-baseline',
  'reactlynx.spec.ts › reactlynx3 tests › elements › text › basic-element-text-linear-gradient-color',
  'reactlynx.spec.ts › reactlynx3 tests › elements › text › basic-element-text-maxlength',
  'reactlynx.spec.ts › reactlynx3 tests › elements › text › basic-element-text-maxline',
  'reactlynx.spec.ts › reactlynx3 tests › elements › text › basic-element-text-nest-text',
  'reactlynx.spec.ts › reactlynx3 tests › elements › text › basic-element-text-nest-view',
  'reactlynx.spec.ts › reactlynx3 tests › elements › text › basic-element-text-tail-color-convert',
  'reactlynx.spec.ts › reactlynx3 tests › elements › text › basic-element-text-text-selection › selection-true-boolean-flatten-false',
  'reactlynx.spec.ts › reactlynx3 tests › elements › text › basic-element-text-word-break',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-swiper › basic-element-x-swiper-mode-carry',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-textarea › basic-element-x-textarea-maxlength',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-textarea › basic-element-x-textarea-placeholder-font-size',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-viewpager-ng › basic-element-x-viewpager-ng-select-index',
  'reactlynx.spec.ts › reactlynx3 tests › flex layout › basic-flex-column-container-main-axis-justify-content-start-end-with-direction-rtl',
  'reactlynx.spec.ts › reactlynx3 tests › flex layout › basic-flex-row-container-main-axis-justify-content-start-end-with-direction-rtl',
  'reactlynx.spec.ts › reactlynx3 tests › linear layout › basic-linear-column-container-items-layout-gravity',
  'reactlynx.spec.ts › reactlynx3 tests › linear layout › basic-linear-column-container-main-axis-graverty-center',
  'reactlynx.spec.ts › reactlynx3 tests › linear layout › basic-linear-column-container-main-axis-graverty-start-end-with-direction-rtl',
  'reactlynx.spec.ts › reactlynx3 tests › linear layout › basic-linear-column-container-main-axis-graverty-top-bottom-with-direction-rtl',
  'reactlynx.spec.ts › reactlynx3 tests › linear layout › basic-linear-column-cross-gravity',
  'reactlynx.spec.ts › reactlynx3 tests › linear layout › basic-linear-graverty-space-between',
  'reactlynx.spec.ts › reactlynx3 tests › linear layout › basic-linear-row-container-items-layout-gravity',
  'reactlynx.spec.ts › reactlynx3 tests › linear layout › basic-linear-row-container-main-axis-graverty-center',
  'reactlynx.spec.ts › reactlynx3 tests › linear layout › basic-linear-row-container-main-axis-graverty-right-left-with-direction-rtl',
  'reactlynx.spec.ts › reactlynx3 tests › linear layout › basic-linear-row-container-main-axis-graverty-start-end-with-direction-rtl',
  'reactlynx.spec.ts › reactlynx3 tests › linear layout › basic-linear-row-cross-gravity',
];

const NOT_RULED: readonly (readonly [key: string, observed: string])[] = [];

/** Every entry as it is listed, so that a key listed twice is here twice. */
export const PENDING_ENTRIES: readonly (readonly [string, Pending])[] = [
  ...BACKGROUND_THREAD.map((key) =>
    [key, { reason: 'background thread' }] as const
  ),
  ...EXPECTED_IMAGE_NOT_COMMITTED.map((key) =>
    [key, { reason: 'expected image not committed' }] as const
  ),
  ...NOT_RULED.map(([key, observed]) =>
    [key, { reason: 'not ruled', observed }] as const
  ),
];

export const WEB_CORE_WASM_PENDING: ReadonlyMap<string, Pending> = new Map(
  PENDING_ENTRIES,
);
