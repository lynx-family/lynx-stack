// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// A nested card's main-thread boot, inside the `ShadowRealm` child `frame.ts`
// created for a `frame` element.
//
// It is the page's own boot, in the page's order, minus the `Document`: the
// child shares the page realm's document, and its page is the nested page
// the `frame` element built in its shadow root. Like the page's, it runs
// the card's `root`, loaded synchronously, after the native modules' MTS ES
// modules the view flagged to be imported before an entry, so a card behaves
// the same in a frame as it does as a page. A wrapped function cannot answer a promise, so
// `boot` reports its end through the parent's `done`, as `dispose` does.
//
// Every `await` is a turn in which the parent can let go of the card. Boot
// then stops, so no BTS is connected for a card that is gone and nothing
// renders into a nested page the parent may have freed; `dispose` waits for
// no boot.
//
// Once the entry has loaded, a throwing one included, the boot dispatches the
// frame's `load` at the nested page, bubbling and composed, so the parent hears
// it retargeted to the frame. It is web-core's event
// (`dispatchLynxViewLoadEvent`), not cancelable here, at native's time
// (`FrameElement::SendLoadEvent`, before the nested instance renders). Native's
// does not bubble and is also sent for a failed fetch, with a Lepus
// `frameLoaded` event; those two are not built, so a failed boot dispatches
// nothing. A listener of the parent runs inside the dispatch and can let go of
// this card, and then boot stops there. The card has a background thread of its
// own, as a frame's card has in native and in web-core.
//
// The `loadmetrics` event's `detail` is native's
// (`buildFrameLoadMetricsDetail`). `mode` is always `"standard"` because this
// engine has no embedded mode, and it is sent for every card load because
// native attaches its `FramePerformanceClient` to every frame's render.
// The card's exposure is its own: its BTS hears and stops its own elements
// alone. On `dispose` the card sends its exposed elements a last `disexposure`,
// as native's card does when it is torn down, and waits for this realm's next
// flush of records to reach the card's BTS before it disposes of the BTS. The
// parent's `resetFrame`, in `done`, frees the nested page, so this realm's page
// root then names a freed node: nothing on the way to `closeRealm` may read it,
// which is why `__DestroyLifetime` runs before `done` and what the BTS says
// meanwhile is ignored.
//
// The runtime that uses this package makes the element PAPI and the
// main-thread runtime before this.

import type { ElementPapi } from './element-papi.js';
import type { MainThreadRuntime } from './main-thread-runtime.js';
import type { WebCoreWasmNative } from './native.js';
import { splitRecord } from './record.js';
import { bundleStyleSheetURL, sectionURL } from './section-url.js';

/** Makes the boot of one card that a `frame` element shows. */
export function createFrameBoot(
  {
    adoptStyleSheet,
    closeRealm,
    framePage,
    hasStyleSheet,
    markLoadTiming,
    parentNode,
  }: Pick<
    WebCoreWasmNative,
    | 'adoptStyleSheet'
    | 'closeRealm'
    | 'framePage'
    | 'hasStyleSheet'
    | 'markLoadTiming'
    | 'parentNode'
  >,
  {
    _ReportError,
    __WebCoreWasmConnectBackground,
    __WebCoreWasmDispose,
    __WebCoreWasmInitEntry,
    __WebCoreWasmInitializeMTS,
    __WebCoreWasmRunEntry,
    __WebCoreWasmProcessInitData,
    __WebCoreWasmRenderPage,
    __WebCoreWasmUpdateData,
    __WebCoreWasmUpdateGlobalProps,
    lynx,
  }: Pick<
    MainThreadRuntime,
    | '_ReportError'
    | '__WebCoreWasmConnectBackground'
    | '__WebCoreWasmDispose'
    | '__WebCoreWasmInitEntry'
    | '__WebCoreWasmInitializeMTS'
    | '__WebCoreWasmRunEntry'
    | '__WebCoreWasmProcessInitData'
    | '__WebCoreWasmRenderPage'
    | '__WebCoreWasmUpdateData'
    | '__WebCoreWasmUpdateGlobalProps'
    | 'lynx'
  >,
  {
    __WebCoreWasmAfterExposureRecords,
    __WebCoreWasmSwitchExposure,
    __WebCoreWasmUsePageRoot,
    __CreateEvent,
    __DispatchEvent,
    __FlushElementTree,
    __GetPageElement,
  }: Pick<
    ElementPapi,
    | '__WebCoreWasmAfterExposureRecords'
    | '__WebCoreWasmSwitchExposure'
    | '__WebCoreWasmUsePageRoot'
    | '__CreateEvent'
    | '__DispatchEvent'
    | '__FlushElementTree'
    | '__GetPageElement'
  >,
  { __WebCoreWasmCloseFrames }: {
    __WebCoreWasmCloseFrames(onClosed?: () => void): undefined;
  },
) {
  /**
   * Whether `dispose` has run: the frame let go of this card, which a listener
   * of the parent's can do from inside `boot`'s `load` dispatch, and the parent
   * can do in any turn `boot` awaits.
   */
  let disposed = false;

  /** The frame's `src` as written, which `loadmetrics` names: set by `boot`. */
  let frameSrc = '';

  /**
   * Boots the card at `url` into the frame `frameId`, and calls `done` with
   * whether boot ran through: `false` for a failure, which is reported here
   * already, and for a card the frame let go of while it booted. A `done` that
   * throws is reported here.
   *
   * Every argument but `done` is a primitive, because only primitives and
   * functions cross into a `ShadowRealm`'s wrapped function, and a function
   * crosses as a wrapped function of the parent's. `url` is the container URL
   * — the frame's `src` resolved against the view's base — and becomes this
   * realm's `__Card__`, the `bundleName` every `chunkURL` and `styleSheetURL`
   * of the card is written from, so
   * they name the URLs the container's installer registered under the same
   * string. `src` is the frame's `src` as written, which the frame's `load`
   * names. `beforeEntry` is the record of the `lynx:<name>` MTS ES modules the view
   * flagged to be imported before an entry; the `root` is loaded synchronously
   * after them.
   *
   * Boot returns at its first `await`; the rest runs as the imports settle.
   */
  function boot(
    frameId: number,
    url: string,
    src: string,
    initDataJson: string,
    globalPropsJson: string,
    systemInfoJson: string,
    beforeEntry: string,
    done: (booted: boolean) => void,
  ): void {
    frameSrc = src;
    void run(
      frameId,
      url,
      src,
      initDataJson,
      globalPropsJson,
      systemInfoJson,
      beforeEntry,
    )
      .then(booted => {
        done(booted);
      })
      .catch(error => {
        _ReportError(error);
      });
  }

  /**
   * `boot`'s steps, answering what `done` is told.
   *
   * The flagged modules are imported one after another and then the card's
   * `root` is run, inside one `try`, as the page's boot runs its entry: they are
   * app code, so what one throws is reported as the page's entry's is, the rest
   * do not run, and boot goes on to connect the BTS and render what was
   * built, as the page's boot renders a page whose entry threw. Between the
   * imports and the BTS, the frame's `load` is dispatched at the nested page
   * ([`dispatchLoad`]); what that dispatch throws is reported here — a
   * listener's throw never reaches it, being reported by the host — and boot
   * goes on.
   *
   * Each `await` and the dispatch, whose parent listeners run inside it, are
   * where the parent can let go of this card: a new `src`, a disconnection, a
   * collected frame. `dispose` has run then, and the parent may have freed the
   * nested page already, so boot stops there and answers `false`.
   */
  async function run(
    frameId: number,
    url: string,
    src: string,
    initDataJson: string,
    globalPropsJson: string,
    systemInfoJson: string,
    beforeEntry: string,
  ): Promise<boolean> {
    try {
      // Refused past eight frames deep, so a card that embeds itself stops.
      const page = framePage(frameId);
      __WebCoreWasmUsePageRoot(page);
      __WebCoreWasmInitializeMTS({
        initData: JSON.parse(initDataJson),
        globalProps: JSON.parse(globalPropsJson),
        systemInfo: JSON.parse(systemInfoJson),
        enableJSDataProcessor: false,
        nativeModuleEsmsBeforeEntry: beforeEntry,
      });
      // The card's `root` may clear `lynx.__initData`; boot keeps its own copy.
      let data = lynx.__initData;
      // Before the root's body runs, so its `__Card__` is the card's URL.
      __WebCoreWasmInitEntry(url);
      // The card's own page CSS, mounted on the frame's shadow root — the
      // nested page's parent — so it styles the nested tree alone. A card
      // without one has none registered.
      const sheet = bundleStyleSheetURL(url);
      if (hasStyleSheet(sheet)) adoptStyleSheet(sheet, shadowRootOf(page));
      // The card's load: it begins with its `root`'s evaluation, and ends at
      // this realm's first flush after the render below.
      markLoadTiming('vmExecuteStart', url);
      try {
        for (const specifier of splitRecord(beforeEntry)) {
          await import(
            /* webpackIgnore: true */ /* @vite-ignore */ specifier
          );
          if (disposed) break;
        }
        if (!disposed) __WebCoreWasmRunEntry(sectionURL('root', url));
      } catch (error) {
        // Raised again as a rejection nothing handles, as the page's boot
        // raises its entry's: the checkpoint of the entry that ran this
        // reports it.
        void Promise.reject(error);
      }
      markLoadTiming('vmExecuteEnd');
      if (disposed) return false;
      // The entry has loaded, whether or not it threw.
      try {
        dispatchLoad(src);
      } catch (error) {
        _ReportError(error);
      }
      if (disposed) return false;
      data = __WebCoreWasmProcessInitData(data);
      // After the `root` ran, and before the render, as on the page.
      __WebCoreWasmConnectBackground(data);
      __WebCoreWasmRenderPage(data);
      // Queued after the jobs the lifecycle hooks already scheduled, as the
      // page's boot queues its flush.
      void Promise.resolve().then(() => __FlushElementTree()).catch(error => {
        _ReportError(error);
      });
      return true;
    } catch (error) {
      _ReportError(error);
      return false;
    }
  }

  /**
   * Takes the frame's new `data`, JSON text of a plain object, as the page's
   * `update_data` takes the view's with no processor name and no reset: the
   * card's `processData` with the default processor, then its `updatePage`,
   * which is the card's own code, and merges the update into the card's data
   * as that code does; then the processed data is posted to the card's BTS as
   * `updateCardData`, which is what re-renders a ReactLynx card once its first
   * screen is out. What fails is the card's and is reported here, so nothing
   * crosses back.
   */
  function updateData(json: string): void {
    try {
      const taken = __WebCoreWasmUpdateData(JSON.parse(json), '', false);
      taken?.catch(() => {
        // The BTS's Worker has logged what its script threw.
      });
    } catch (error) {
      _ReportError(error);
    }
  }

  /**
   * Takes the frame's new `global-props`, JSON text of a plain object, as the
   * page's `update_global_props` takes the view's: merged over the card's
   * current global props, its top-level keys replacing theirs, the merged
   * object handed to the card's own `updateGlobalProps`, and then to the card's
   * BTS. What it merges over is what `boot` handed
   * `__WebCoreWasmInitializeMTS`, which seeds the same host copy the page's boot
   * seeds.
   */
  function updateGlobalProps(json: string): void {
    try {
      __WebCoreWasmUpdateGlobalProps(JSON.parse(json));
    } catch (error) {
      _ReportError(error);
    }
  }

  /**
   * Dispatches the frame's `load` at this realm's page root, the nested page
   * `__WebCoreWasmUsePageRoot` chose: bubbling and composed, so the realm that holds
   * the frame's handle hears it retargeted to the frame, with web-core's
   * success `detail` and `src`, the frame's `src` as written — web-core's
   * `host.url`, native's `data->src` — for its `url`.
   */
  function dispatchLoad(src: string): void {
    const event = __CreateEvent(
      // Native's `Event::EventType::kCustomEvent`, which `__CreateEvent`
      // accepts and ignores.
      8,
      'load',
      { bubbles: true, composed: true },
      { statusCode: 0, statusMessage: 'success', url: src },
    );
    __DispatchEvent(__GetPageElement(), event);
  }

  /**
   * Dispatches the frame's `loadmetrics` at this realm's page root, as
   * [`dispatchLoad`] dispatches `load`: the host calls it once the card's
   * load has completed, with `json`, the card's `pipeline.loadBundle` entry
   * as Lynx's JSON text, which becomes the detail's `entry` object here, in
   * the realm that reads it. A card the frame let go of dispatches nothing.
   * What the dispatch throws is reported here; a listener's throw is reported
   * by the host, in the listener's realm.
   */
  function __WebCoreWasmLoadMetrics(json: string): void {
    if (disposed) return;
    try {
      const event = __CreateEvent(
        8,
        'loadmetrics',
        { bubbles: true, composed: true },
        // This engine has no embedded mode, so every card is native's
        // `standard` one.
        { url: frameSrc, mode: 'standard', entry: JSON.parse(json) as unknown },
      );
      __DispatchEvent(__GetPageElement(), event);
    } catch (error) {
      _ReportError(error);
    }
  }

  /** The shadow root the nested page `page` sits in: its parent. */
  function shadowRootOf(page: number): number {
    const shadow = parentNode(page);
    if (shadow === null) throw new Error('the nested page is in no frame');
    return shadow;
  }

  /**
   * Lets go of this card: stops its exposure with `sendEvent` — every element
   * this realm registered, and those it registers from here on — which
   * answers how many `disexposure` records it queued, and lets go of every
   * card a frame of this realm loaded; once those records are posted to the
   * card's BTS ([`__WebCoreWasmAfterExposureRecords`]) and every such card has
   * posted its own, the card's BTS — `__DestroyLifetime`, after which nothing is
   * sent to it — then this realm itself, which the host frees outside every
   * JavaScript call, and `done`, the parent's, which resets the frame.
   *
   * Returns at once. When the stop queued nothing and no frame's card waits,
   * everything up to `done` has happened by then; otherwise it happens in the
   * host's next intersection delivery entry, one main-thread entry later,
   * after the records were dispatched at the card's still-live elements.
   * The nested page, with what the card built under it, is the parent's to
   * free, with `resetFrame`, in `done`, and this realm ignores what its BTS
   * says from its disposal on.
   */
  function dispose(done?: () => void): void {
    disposed = true;
    let pending = 2;
    const arrive = () => {
      pending -= 1;
      if (pending > 0) return;
      try {
        __WebCoreWasmDispose();
      } catch (error) {
        _ReportError(error);
      }
      closeRealm();
      try {
        done?.();
      } catch (error) {
        _ReportError(error);
      }
    };
    let queued = 0;
    try {
      queued = __WebCoreWasmSwitchExposure(false, true);
    } catch (error) {
      _ReportError(error);
    }
    __WebCoreWasmCloseFrames(arrive);
    if (queued > 0) __WebCoreWasmAfterExposureRecords(arrive);
    else arrive();
  }

  return {
    __WebCoreWasmLoadMetrics,
    boot,
    dispose,
    updateData,
    updateGlobalProps,
  };
}
