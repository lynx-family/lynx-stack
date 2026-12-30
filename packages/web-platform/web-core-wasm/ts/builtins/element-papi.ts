// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { type AbortState, domError, signalOption } from './event-target.ts';
import type { WebCoreWasmNative } from './native.ts';
import { splitRecord } from './record.ts';

// The Lynx Element PAPI runtime.
//
// `createElementPapi` makes the PAPI of one card. It reaches the engine only
// through the card's host (`native.ts`). What it returns are the MTS bindings,
// plus the one lifecycle member — the `Document` class the boot text
// constructs — which is no PAPI member. It installs no globals:
// `main-thread-runtime.ts` puts the same PAPI functions on the card's scope
// (`mainThreadGlobals`).
//
// # Element PAPI scope
//
// | PAPI | Backed by |
// | --- | --- |
// | `__CreatePage(componentID, componentCSSID)` | native `createPage` member |
// | `__CreateElement(tag, parentComponentUniqueID)` | native `createElement` member |
// | `__CreateWrapperElement(parentComponentUniqueID)` | native `createElement` member |
// | `__CreateText(parentComponentUniqueID)` | native `createElement` member |
// | `__CreateImage(parentComponentUniqueID)` | native `createElement` member |
// | `__CreateView(parentComponentUniqueID)` | native `createElement` member |
// | `__CreateScrollView(parentComponentUniqueID)` | native `createElement` member |
// | `__CreateRawText(text)` | native `createRawText` member |
// | `__CreateList(parentComponentUniqueID, ...)` | native `createElement` member + this runtime's own store |
// | `__CreateFrame(parentComponentUniqueID)` | native `createElement` member; its `src`, `data` and `global-props` drive `frame.ts` |
// | `__AppendElement(parent, child)` | native `insertBefore` member |
// | `__InsertElementBefore(parent, child, reference?)` | native `insertBefore` member |
// | `__RemoveElement(parent, child)` | native `removeElement` member |
// | `__ReplaceElement(newElement, oldElement)` | native `replaceElement` member |
// | `__ReplaceElements(parent, newChildren, oldChildren?)` | native `replaceElements` member |
// | `__SwapElement(childA, childB)` | native `swapElement` / `replaceElement` members |
// | `__SetClasses(element, classNames)` | native `setAttribute` / `removeAttribute` members |
// | `__SetID(element, id)` | native `setAttribute` / `removeAttribute` members |
// | `__GetID(element)` | native `getAttribute` member |
// | `__GetTag(element)` | native `tagName` member |
// | `__GetChildren(element)` | native `childElementIds` member (`Float64Array`) + this runtime's handle index |
// | `__GetAttributeByName(element, name)` | native `getAttribute` member |
// | `__GetAttributeNames(element)` | native `attributeNames` member |
// | `__GetElementUniqueID(element)` | the handle's own node id |  // (= its Lynx unique id)
// | `__SetInlineStyles(element, value)` | native `setAttribute` / `removeAttribute` / `setInlineStyles` members |
// | `__AddInlineStyle(element, property, value)` | native `setInlineStyleProperty`; CSS names, not numeric native IDs |
// | `__SetDataset` / `__GetDataset` / `__AddDataset` | typed per-element values in this realm, each reflected as a `data-<key>` attribute through native `setAttribute` / `removeAttribute` |
// | `__SetCSSId(elements, cssId, entryName?)` | native `setCssIds` / `setAttribute` / `removeAttribute` exports (`l-css-id`) |
// | `__SetAttribute(element, name, value)` | native `setAttribute` / `removeAttribute` exports; `update-list-info` instead drives the list callbacks over `childElementIds` / `createPlaceholders` / `removeElement` / `releaseElement` |
// | `__UpdateListCallbacks(list, ...)` | this runtime's own store |
// | `__AddEvent(element, type, name, handler)` | this runtime's own store |
// | `__GetEvent(element, name, type)` | this runtime's own store |
// | `__GetEvents(element)` | this runtime's own store |
// | `__SetEvents(element, events)` | this runtime's own store |
// | `__AddEventListener(element, name, callback, options?)` | this runtime's own store |
// | `__RemoveEventListener(element, name, callback, options?)` | this runtime's own store |
// | `__StopPropagation(event)` | the event object's own method |
// | `__StopImmediatePropagation(event)` | the event object's own method |
// | `__CreateEvent(type, name, options, detail)` | native `timelineMilliseconds` member; the event object is this runtime's |
// | `__DispatchEvent(element, event)` | native `dispatchEvent` member + this runtime's own walk |
// | `__GetPageElement()` | the page handle `__CreatePage` minted |
// | `__QuerySelector(element, selector, params)` | native `queryElementIds` member + this runtime's handle index |
// | `__QuerySelectorAll(element, selector, params)` | native `queryElementIds` member + this runtime's handle index |
// | `__InvokeUIMethod(element, method, params, callback)` | native `callElementMethod` + `getAttribute` exports + this runtime's dataset store; a `canvas`'s `transferControlToOffscreen`, native `canvasTransferControl` + `canvasDetach` |
// | `__GetComputedStyleByKey(element, key)` | native `getComputedStyleMap` member |
// | `__ElementAnimate(element, [operation, name, keyframes?, options?])` | native `animateElement` / `playAnimation` / `pauseAnimation` / `cancelAnimation` / `finishAnimation` / `releaseAnimation` exports + this runtime's per-name table |
// | `__FlushElementTree(element?, options?)` | native `flushElementTree` member, with `options.pipelineOptions.pipelineID` and `options.__lynx_timing_flag`; a list cell's flush (`options.listID`) commits nothing |
//
// Everything else — `__DropElement` (absent from every web-core
// generation), `__AddClass`,
// component-info, config and template-part members, the rest of
// tree querying (`__GetParent`, `__FirstElement`, `__LastElement`,
// `__NextElement`, `__ElementIsEqual`, `__GetAttributes`), and list cell
// recycling — is not implemented. A bundle that reaches for another member
// fails at the missing global, not silently.
//
// `__SetCSSId` writes web-core's `l-css-id` attribute
// (`packages/web-platform/web-core/src/main_thread/client/element_apis/style_apis.rs:16-52`).
// The engine lowers each scoped `StyleInfo` fragment's rules with a
// `:where([l-css-id="N"])` guard, so the attribute is what selects which
// fragment's rules an element matches; the cascade itself is stylo's.
//
// A `frame` handle — from `__CreateFrame`, or `__CreateElement("frame")` — is
// marked under a realm-local symbol, and an `src` written to it is handed,
// after the native write, to `frame.ts`, which loads that card into
// a `ShadowRealm` that renders under the frame's nested page; so are its `data`
// and `global-props`, as JSON text, which that card boots with or takes as an
// update. The handle also gets this file's own listener for the two internal
// events the host dispatches at a frame as it is connected and disconnected,
// `web-core-wasm:frameconnected` and `web-core-wasm:framedisconnected`, which
// hand the change to `frame.ts`; so the listener table invites the
// realm that holds the frame's handle, a card's own frames included, and no app
// can name, list or remove that listener. In that child, `__CreatePage` answers
// the nested page: `frame-boot.ts` names it with
// `__WebCoreWasmUsePageRoot` before the card runs. Native's `FiberCreateFrame`
// (`lynx/core/runtime/lepus/bindings/renderer_functions.cc`) and web-core's
// `__CreateFrame` (`CreateFramePAPI = CreateViewPAPI`) both take the parent
// component id alone.
//
// # Events
//
// An element handle is an `EventTarget`. Listeners are JavaScript closures
// filed on the handle itself, under this file's symbols, and they die with
// it — no callback ever crosses into Rust. On the handle rather
// than in a map keyed by it: a map that held its values strongly would, for a
// listener that captured its own element, keep the handle — and through it the
// element, and everything the element
// holds — alive for the life of the realm. A closure reachable only from the
// handle it captures is a cycle with no root, which the collector does free.
//
// Registration is the standard's: identity is (element, name, callback,
// capture), a second add of those four is ignored outright, and `once` and
// capture behave as `addEventListener`'s do.
//
// **The kernel walks; this file runs the Lynx walk over the steps it holds.**
// The host computes the event path while it holds the document and walks it
// once, in Rust: the engine's components hear each step there, and at the
// path's top step the host releases the document and calls each realm that
// listens once, the page realm first, with the whole path:
// `__WebCoreWasmDispatchEvent(name, bubbles, timestamp, stepCount,
// ...nodeTargetPairs, extraCount, ...extraNameValuePairs, detailKind,
// ...detailValues)`, where the `stepCount` pairs are the path in target-first
// order — every step but the shadow roots and the nodes freed since the path
// was computed — each the step's node id and then the shadow-retargeted target
// of that step. Numbers, as a touch event's points cross, because the boundary
// takes primitives and structured clones only and a clone can be minted by the
// realm alone. Releasing the document before the call is what lets a listener
// mutate the tree. This file runs the Lynx walk over the steps it holds handles
// for and skips the rest: in the page realm a UA component's shadow content and
// every frame's card, in a frame's card everything outside its nested page.
// `event.target` is the target of the first step it holds. The host calls this
// realm only when it has something to run: a registration on the path that the
// path's passes reach, a `global-bindEvent` for the name on a node whose tree
// root (the document node, or the frame's shadow root for a card) is on the
// path, or, for `keydown` and `keyup`, a `global-bindEvent` for the name
// anywhere — web-core listens for those on `document`. A realm that holds no
// step of the path — a frame's card hearing a key, whose target is the document
// element — runs its global pass alone, with each delivery's `target` the
// element that registered. Several realms on one path each run their own walk,
// the page's first: one realm's `catch` ends its own walk and no other's, as
// web-core walks each card's shadow root apart.
//
// **Kernel events are W3C; this file is the Lynx layer**. The host dispatches every event whose name exists in W3C with
// W3C's shape: `detailKind` and the values behind it are the W3C payload, and
// the members a W3C event interface has (`MouseEvent`'s, `WheelEvent`'s,
// `KeyboardEvent`'s, `PointerEvent`'s) go on the event object here. What a Lynx
// handler reads beside that, when the host can compute it cheaply, crosses as
// **extras**: `extraCount` name/value pairs, which become the Lynx `detail`
// whenever there are any — an `<image>` `load`'s `{width, height}`, a
// `scroll`'s `scrollTop`, `scrollLeft`, `scrollHeight`, `scrollWidth`,
// `deltaX`, `deltaY` and `isDragging`, an `<x-markdown>` `link`'s `url`,
// `content` and `contentId` (strings; a key the component had no value for is
// not sent, so the `detail` has no such key). No rule here knows an extra's
// name, except for the two Lynx layout events, whose `detail` is built from
// their extras by `layoutDetailOf`: `layoutchange`'s `{id, dataset, width,
// height, left, top, right, bottom}` from four numbers and the target, and a
// `text` `layout`'s `{lineCount, lines, size}` from three numbers and the
// lines' JSON text. With no extras, the `detail` is this file's default shaping
// of the payload: `{x, y}` for a pointer or touch event, `{}` for a wheel
// (native's), the exposure object for `uiappear`/`uidisappear`, `{}` otherwise.
// The Lynx-only events (`tap`, `longpress`, `uiappear`, the components' own)
// keep Lynx's structure.
//
// `timestamp` is the event's own, in milliseconds on the view's timeline.
// `detailKind` names one W3C payload *shape*, never an event name:
//
// - `DETAIL_POSITION` — every routed pointer, wheel and touch event, eight
//   values: the device position; the wheel delta; `button`, `buttons`,
//   `pointerId` and `pointerType` — each `undefined` for a shape without
//   it, which is how the three shapes are told apart — then four numbers per
//   touch point (`identifier`, `x`, `y`, and a flag bitmask over
//   `touches`/`targetTouches`/`changedTouches`), which the four touch events
//   alone carry. A pointer shape puts `x`, `y`, `clientX`, `clientY`,
//   `pageX`, `pageY`, `button` and `buttons` on the event object, and a
//   `pointer*` event `pointerId` and `pointerType` too; a wheel shape puts
//   `deltaX`, `deltaY` and the six coordinates there (`positionMembers`).
// - `DETAIL_EMPTY` — nothing: an `error`, a `load`, a `scroll`, a dialog's
//   events.
// - `DETAIL_KEY` — `keydown` and `keyup`: the W3C `key` and `code` strings,
//   `repeat` as a boolean, and a modifier bitmask (alt 1, ctrl 2, meta 4,
//   shift 8). They become `key`, `code`, `repeat`, `altKey`, `ctrlKey`,
//   `metaKey` and `shiftKey` on the event object itself, where
//   `KeyboardEvent` and web-core (`createCrossThreadEvent.ts`) put them; the
//   `detail` is `{}`. The target is the focused editing host, or the page
//   element when nothing is focused.
// - `DETAIL_INPUT` — `beforeinput` and `input` (Input Events Level 2): the
//   `inputType` string, `data` as a string or null, and `isComposing` as a
//   boolean, which become those three members of the event object itself,
//   where `InputEvent` puts them; the `detail` is `{}`.
// - `DETAIL_COMPOSITION` — `compositionstart`, `compositionupdate` and
//   `compositionend`: the `data` string, `CompositionEvent.data` on the event
//   object; the `detail` is `{}`.
// - `DETAIL_FOCUS` — `focus`, `blur`, `focusin` and `focusout`: the
//   `relatedTarget`'s node id, or null. The event's `relatedTarget` is that
//   element's descriptor, or null when there is none or script holds no
//   handle of it (an element of a UA shadow tree); the `detail` is `{}`.
// - `DETAIL_EXPOSURE` — an element's `uiappear` or `uidisappear`: no values
//   either. The `detail` is web-core's (`ExposureServices.ts:198-208`), built
//   here out of the event's own target: its node id as `unique-id`, and its
//   `exposure-id` (null when it has none) and `exposure-scene` (`""` when it
//   has none), each under both of web-core's spellings. The target is live,
//   because the host resolves it before it calls, so its attributes answer.
//   An element's global exposure records are not this kind: each is an
//   event of its own, `web-core-wasm:exposure`, dispatched at the element, not
//   bubbling, with three extras (`exposureID`, `exposureScene`, `appeared`)
//   — see "Exposure records" below.
// - `DETAIL_CONTENT_VISIBILITY` — `contentvisibilityautostatechange`
//   (css-contain-2 §4.4): `skipped` as a boolean, which becomes
//   `ContentVisibilityAutoStateChangeEvent.skipped` on the event object; the
//   `detail` is `{}`, as web-core's cross-thread event has it. It bubbles
//   and is targeted at the `content-visibility: auto` element itself.
// - `DETAIL_ANIMATION` — an `animation*` or `transition*` event: the
//   `@keyframes` name or the transitioned property's name, which becomes
//   web-core's `params` on the event object
//   (`createCrossThreadEvent.ts`); the `detail` is `{}`.
// - `DETAIL_CLONED` — a synthetic event another realm dispatched (below):
//   one value, that realm's `event.detail` as the structured clone the host
//   was handed, which becomes the `detail` as it is, with no member put on
//   the event object.
// - `DETAIL_DISPATCHED` — a synthetic event this realm dispatched (below):
//   no values. The event walked is the object `__DispatchEvent` was given,
//   which it left in `pendingSynthetic` for this call, `detail` and all.
//
// From there this file runs the standard's dispatch over that path: the
// capture pass from the last entry to the first, the bubble pass from the
// first to the last, one event object for both, `eventPhase` derived per
// step from whether the step is its own target, and `currentTarget` rebuilt
// per step. One object for the whole dispatch is both the standard's model
// and web-core's, and it is what makes a property one listener writes
// visible to the next. When the dispatch ends — normally, or because a
// listener threw — the standard's last dispatch step runs: `eventPhase` back
// to `NONE` and `currentTarget` to null, so an event a listener kept does not
// go on naming the node the walk stopped on.
//
// **A non-bubbling event narrows two of the three passes and cancels the
// third.** The whole path is always sent, because the capture pass runs over
// all of it whether the event bubbles or not; `bubbles` is what decides the
// rest. The bubble pass runs on the at-target steps alone — the target, plus
// any shadow host standing in for it — and the `global-bindEvent` pass does
// not run at all. That is web-core's `common_event_handler`
// (`web-core/src/main_thread/client/element_apis/event_apis.rs:413-432`):
// capture over the full path unconditionally, then either the full path or
// `[path.first()]`, and `dispatch_global_bind_event` only `if is_bubble`. It
// is handed the event's own `bubbles`
// (`ts/client/mainthread/elementAPIs/WASMJSBinding.ts:254-258`), so nothing
// about it is per-event-name. Lynx's own `<image>` `load` and `error` are the
// events this carries today: web-core builds both with `bubbles: false`
// (`web-elements/src/elements/common/commonEventInitConfiguration.ts`).
//
// Both stop methods are pure local state, kept on the event object under a
// realm-local symbol. `stopPropagation` ends the remaining steps of this
// realm's walk and `stopImmediatePropagation` also skips the rest of the
// current node's registrations; neither crosses the boundary, as web-core's
// never reach the DOM event: the kernel's walk, the components' and the
// other realms' go on.
//
// **A synthetic event is a routed one.** `__CreateEvent(type, name,
// options, detail)` and `__DispatchEvent(element, event)` are native's
// renderer functions of the same names (`renderer_functions.cc:1216-1275`),
// which web-core does not have. `__CreateEvent` builds an
// event object of the shape above, in no dispatch yet: `type` the name
// lowercased, `detail` the given object by reference, `timestamp` read once
// from the host's `timelineMilliseconds`, and `options.bubbles` and
// `options.composed` (both false unless given) kept in its hidden state. Its
// numeric `type`, `options.capture` and `options.cancelable` are accepted
// and ignored: the capture pass always runs, as in web-core and DOM, and
// nothing is cancelable here (below). `__DispatchEvent` leaves the event in
// `pendingSynthetic` and hands the host's `dispatchEvent(node, name,
// bubbles, composed, timestamp, detail)` the element, those facts and the
// event's `detail`, which the call structured-clones, so a `detail` holding
// a function throws there. The host then runs the dispatch the kernel runs
// for a routed event, the same code: the path, the components' walk, and at
// the path's top step one `__WebCoreWasmDispatchEvent` call into each realm the
// listener table invites, the page realm first and then the frames' cards in
// construction order. Every other realm is handed the clone as a
// `DETAIL_CLONED` detail, so the page realm's `bindEvent` on a frame hears a
// card's `composed` event, retargeted to the frame. This realm is called in
// its own place in that order, when it is invited, with `DETAIL_DISPATCHED`,
// and walks the pending object rather than a new one, so its listeners see
// the object `__DispatchEvent` was given and `__StopPropagation` on it ends
// this walk. What any realm's listener throws, this realm's included, is
// that realm's failure, reported by the host, and does not reach the
// `__DispatchEvent` call, which answers `true`, since nothing cancels. A
// listener may dispatch an event of its own from inside the walk, which
// leaves its own pending object and puts the outer one back when it ends. An
// event whose dispatch is running cannot be dispatched again (a `TypeError`,
// where DOM throws `InvalidStateError`); a finished one can.
//
// **What the host learns is the registrations, minus the callbacks.** Per
// (element, name), the passes this realm's registrations there run in:
// `listenerOpened(node, name, kinds)` — `kinds` 1 for the bubble pass
// (`__AddEventListener`'s bubble list, `bindEvent`, `catchEvent`), 2 for the
// capture pass (the capture list, `capture-bind`, `capture-catch`), 4 for
// `global-bindEvent`, or'ed — when the element's first registration for the
// name appears or its kinds change, and `listenerClosed(node, name)` when its
// last goes. Only this file can know those transitions, because every
// registration kind lives here — two closure lists and four `__AddEvent` maps —
// so [`reconcile`] decides them, and keeps the kinds it last reported on the
// handle's collection record. The host keeps them in the document's listener
// table, which decides which realms a dispatch calls and where, the name set
// the view listens for (a name nothing listens for never becomes a dispatch),
// whether a component produces an event no one would hear, and which elements
// are detected for exposure: an element with a `web-core-wasm:exposure` row is,
// and one with a `uiappear` or `uidisappear` row besides hears those two. A
// collected element tells nothing: the host drops a freed element's rows
// itself.
//
// # Exposure records
//
// The `exposure` and `disexposure` global events the background thread hears
// are built here, one entry per element, out of the `web-core-wasm:exposure`
// events the host dispatches at each element whose exposure changed and which
// carries a non-empty `exposure-id`. This file files its own listener for that
// name on an element while the element wants its records — while its
// `exposure-id` is non-empty, or while any registration of any form for
// `uiappear` or `uidisappear` is filed on it — and that row is what registers
// the element with the host. An exposed element keeps the row until its
// `disexposure` arrives, so the record the host owes for an `exposure-id`
// removed or changed still reaches it ([`syncExposureListener`]). One
// delivery's records are dispatched under one microtask checkpoint, and one
// promise job sends them as one `exposure` list and then one `disexposure` list
// through `main-thread-runtime.ts` ([`queueExposureRecord`]). A freed element is
// sent no record: nothing is left to dispatch at. A frame's card let go of
// waits for its next flush before its BTS is disposed of
// ([`__WebCoreWasmAfterExposureRecords`]), so the last `disexposure` list its
// stop queued reaches that BTS first.
//
// The elements this file filed that listener on are this realm's
// registered elements, and they are what its exposure switch reaches
// ([`__WebCoreWasmSwitchExposure`]): `lynx.stopExposure` and `resumeExposure`
// hand the host their ids, which only this realm knows, so a frame's card
// stops its own elements and the page its own. The
// host keeps one stopped mark per element; this file keeps whether the
// realm is stopped, and stops an element it registers meanwhile right after
// filing its listener, so the element waits for the resume.
//
// # `__AddEvent`, the other registration form
//
// `__AddEventListener` files a callable under the standard's identity.
// `__AddEvent` files handlers under a Lynx dispatch form — `bindEvent`,
// `catchEvent`, `capture-bind`, `capture-catch`, `global-bindEvent`. It is
// the form ReactLynx's compiled output uses for every `bind*`/`catch*` prop,
// so it is the one a real card exercises.
//
// **Two handler kinds, filed apart.** A *string* is an opaque
// background-thread handler name; an *object* is a worklet. Each element
// holds one of each per event name, and a call of one kind never disturbs
// the other — a `main-thread:bindtap` and a `bindtap` on the same element
// both run. That is both references' shape: native Lynx keeps `static_events_`
// beside `lepus_events_` (`attribute_holder.h`), and web-core keeps a
// cross-thread-handler map beside a run-worklet map, which its `__AddEvent`
// writes to by the handler's type (`createElementAPI.ts`). Only a nullish
// handler clears, and it clears both kinds, as web-core's does.
//
// Within a kind the key is the event *name* alone, with the dispatch form
// carried inside the entry, which is native Lynx's `insert_or_assign`: filing
// `catchtap` over `bindtap` of the same kind replaces it, form included.
//
// The two registration forms share one delivery per step and one name count.
// The form supplies what the standard's identity does not carry: which pass
// to file in, and whether the walk ends after this node.
//
// What a handler *is* decides where it runs. A worklet runs through the
// card's own `runWorklet`. A string is published with a snapshot of the event
// through the MTS runtime. A `catch` form ends the walk before either
// kind is delivered, because ending it is the form's doing, not the
// handler's. Anything else non-nullish is ignored, neither filed nor clearing
// what the name held, which is web-core's behavior for it. Native Lynx would
// take a callable and file it as a Lepus handler; web-core has nowhere to run
// one, and matching web-core is the compatibility target.
//
// `global-bindEvent` is filed in its own slot and delivered in a pass of its
// own, after the two path passes. It is not a pass over the path: every
// element holding a global registration for the name is delivered to, in
// registration order, whatever path the event took and whether or not a
// `catch` ended the walk over it — web-core's `common_event_handler` calls
// `dispatch_global_bind_event` unconditionally. The ids to visit are kept in
// this file's own registry of (name, node ids), which is what web-core's
// `update_global_bind_events` keeps too. A global delivery therefore has no
// `eventPhase`: `NONE`, since no step of any path produced it.
//
// # What is deliberately absent
//
// The pieces of `__AddEventListener` that duplicate `__AddEvent`:
// `closure_type` selecting a background handler string, and `bind_type`
// selecting Lynx's `catch` forms. A card that wants either has `__AddEvent`.
//
// List cell *recycling*. The data protocol itself is here:
// `__CreateList`/`__UpdateListCallbacks` file the callbacks and
// `__SetAttribute(element, "update-list-info", …)` services them in a
// microtask over the host's `childElementIds`, `createPlaceholders`,
// `removeElement` and `releaseElement` (see [`updateListInfo`]). What is
// absent is the layer above it — a recycling pool, a virtualization window,
// and the `componentAtIndexes` batch callback, which is filed and never
// called, as in web-core.
//
// There is no `preventDefault`, no `cancelable` and no `defaultPrevented`
// (the 2026-08-17 ruling, which stands): a Lynx event object has no
// `preventDefault`, and web-core registers its root listeners
// `passive: true`, so no Lynx handler cancels anything there either. The
// editing events (`beforeinput` among them) are dispatched not cancelable,
// and their default actions run whatever a listener does. Suppressing a
// built-in behavior goes through gesture arbitration, on the separate
// `InputEvent::default_prevented` seam.
//
// # Identity and lifecycle
//
// - An element handle is a plain object carrying its DOM `NodeId` under a
//   realm-local symbol — web-core's `uniqueIdSymbol` shape; every PAPI
//   return of an element yields the same object it was created with.
//   `parentComponentUniqueID` and `__CreatePage`'s arguments are accepted
//   for PAPI shape and unused. In web-core an element inherits the css id
//   of the component it is created under (`create_element_common`,
//   `web-core/src/main_thread/client/main_thread_context.rs:106-148`), but
//   ReactLynx creates the page as `__CreatePage('0', 0)`
//   (`react/runtime/src/snapshot/lynx/calledByNative.ts:101`) and every
//   element under it, so what it would inherit is 0; its scoped elements
//   are marked by `__SetCSSId` instead. `__CreateComponent`, the creator
//   that names a css id of its own, is not implemented.
// - **That number is Lynx's `unique_id`, and nothing here mints it.** The
//   DOM issues it when the element is created and this runtime only carries
//   it: there is no counter in this file, and `__GetElementUniqueID` reports
//   back exactly what the creating PAPI was handed. One id space, one
//   authority. Older web-core generations kept a JS-side counter beside the
//   native id; that split does not exist here.
// - A `unique_id` is never reissued. Freeing an element retires its id for
//   the life of the document, so an id a bundle stashed in a variable after
//   its handle died can only ever name something gone, never a later element
//   that happens to sit in the freed one's storage. Nothing in this file has
//   to guard against that case because it cannot arise.
// - **A handle is the one thing that holds its element.** Collection is the
//   only way it lets go, web-core's model: every non-page handle is
//   registered with a FinalizationRegistry whose cleanup calls the native
//   `dropElement`, which frees that element: outside a shadow tree its
//   element children are unlinked and go on as detached roots, each held by
//   its own handle, and inside one (a frame's nested page and what is under
//   it) they are freed with it, while the text node a `raw-text` reflects
//   goes with it in both cases, because no handle could ever name one.
//   Cleanup runs as a pending job at the host's job checkpoints, and never
//   at realm teardown, so the last committed tree survives the bootstrap
//   realm.
// - **A handle holds the handles of its children**, in the set under
//   [`ownedChildren`], maintained by the six tree mutations. That is what
//   makes the rule above safe: the page's handle is permanent, so every
//   *connected* element's handle is reachable from it through this chain and
//   cannot be collected while its element is on screen. A ReactLynx list
//   recycling a cell — handing its elements from one snapshot instance to
//   another, then deleting the old `__elements` array — drops the card's own
//   references and no more; the elements stay because their parents hold
//   them. What ends a subtree is detaching it: `__RemoveElement` takes its
//   root out of its parent's set, and once the card lets go too, the whole
//   subtree's handles become unreachable together and are collected as one.
//   The set is unordered and holds nothing but membership — the tree's order
//   is the host's, and asking this side to mirror it would be a second
//   source of truth for the one thing the native tree already answers.
// - **A list's placeholders are the one exception: no handle until script
//   is handed one.** The list keeps their node ids alone
//   ([`handlelessPlaceholders`]), a handle is minted when `__GetChildren`, a
//   query or a dispatch hands one out, and one that never got a handle is
//   freed explicitly, with no collection owed for it.
// - The link the other way is a **number**, the owner's node id, not a
//   reference: a child that pointed back at its parent would make every
//   parent/child pair a cycle, which only a collection can resolve, where
//   plain reference counting frees an unreachable subtree at once. The id is
//   resolved through [`handlesByNodeId`], which holds handles weakly.
// - **A handle reading as gone does not mean its element is.** The
//   cleanup that calls `dropElement` runs in a task after a collection, so
//   between script letting go of a handle and that task the handle is
//   unreachable and its element is fully allocated and fully parented. So
//   the graph answers exactly one question — *which live handle owns this
//   one* — and never "is this element attached", which only the host knows.
//   The same line is what a user-agent component owes this file: it may
//   build and tear down its own shadow content freely, but detaching one of
//   its host's *light* children behind script's back would leave that child
//   filed under a parent it no longer has, and held alive by it.
//   What it does answer soundly is the contrapositive the graph is built on:
//   an owner with no live handle cannot be connected, because a connected
//   element's handle is held by its parent's up to the permanent page
//   handle. So a child of one is off screen whatever the tree says, its
//   owner's set is gone, and its owner's pending `dropElement` will unlink
//   it — which is why filing it under nothing is safe, and why no native
//   operation is ever chosen from this graph.
// - No misuse is validated here: a foreign handle resolves to undefined
//   and the call crashes at the native boundary.
// - **The document is not on this schedule at all.** `class Document`'s
//   constructor calls the native `createDocument`, which builds the document
//   from the configuration it is given plus the view's own resources, which
//   stay on the host side; a realm
//   gets exactly one, and a second construction is refused by the host
//   whichever module asks. The boot module's first statement constructs it and
//   an exported binding holds it for the realm's life, so nothing here
//   releases it and there is no member that could: the document goes when the
//   realm does, and the host frees it after the realm, not from a cleanup
//   job. That is the opposite of the element path above, where cards genuinely
//   unroot handles and deferred idle / high-watermark collection frees what they
//   named.
//   The `Document` is the handle of the document node, whose id
//   `createDocument` answers: it is indexed in [`handlesByNodeId`] as the
//   page handle is, and, like it, never registered for collection. It is an
//   event target — `addEventListener` and `removeEventListener`, and
//   `__AddEventListener` takes it as it takes any handle — and the target of
//   the W3C `selectionchange` the host fires at the document node, a path of
//   one step with no element.

/**
 * The card's scope, as far as `runWorklet` goes: installed there by
 * the card's own bundled worklet runtime, and only once a card actually
 * compiles a main-thread function. `__AddEvent` reads it per delivery rather
 * than capturing it, because this file runs first.
 */
interface WorkletGlobal {
  runWorklet?: (worklet: unknown, params: unknown[]) => void;
}

const nodeIdSymbol = Symbol('nodeId');

/**
 * Which listener list a registration belongs to, and which pass runs it: the
 * bubble pass walks the path's steps in order, the capture pass in reverse.
 */
const BUBBLE = 0;
const CAPTURE = 1;

/**
 * The standard's `Event.eventPhase` values, which are not the pass numbers
 * above: at the target the two do not even correspond, since both passes
 * visit it. A step derives its phase from whether it is its own target.
 */
const NONE = 0;
const CAPTURING_PHASE = 1;
const AT_TARGET = 2;
const BUBBLING_PHASE = 3;

/**
 * Where a handle files its listeners: an event name to a pair of lists
 * indexed by [`BUBBLE`, `CAPTURE`]. A list holds `{ callback, once }` in
 * registration order, which is firing order.
 *
 * On the handle, not in a map keyed by it — see the header's note on
 * maps — so a registration is not what keeps its element
 * alive: it dies with the handle, and nothing else reaches it. The exception
 * is a registration made with a `signal`: the removal it files on that
 * signal holds the handle, which stays reachable from the signal until the
 * listener is removed or the signal aborts ([`dropListener`] withdraws the
 * removal on every path).
 */
const listenersSymbol = Symbol('listeners');
interface Registration {
  callback: Function;
  once: boolean;
  removed: boolean;
  /** The signal it was registered with, and the removal filed there. */
  signal?: AbortState;
  abort?: () => void;
}
type ListenerLists = Map<string, [Registration[], Registration[]]>;

/**
 * The `type` strings `__AddEvent` has to recognize, lowercased the way
 * web-core lowercases both halves on the way in. The fifth form,
 * `bindEvent`, is the default every other test falls through to and so is
 * never compared against.
 */
const CATCH_EVENT = 'catchevent';
const CAPTURE_BIND = 'capture-bind';
const CAPTURE_CATCH = 'capture-catch';
const GLOBAL_BIND = 'global-bindevent';

/**
 * Which of an element's two handler slots a `type` selects: the path forms
 * (`bindEvent`, `catchEvent`, `capture-bind`, `capture-catch`) file in
 * `STATIC`, `global-bindEvent` in `GLOBAL`. Native Lynx splits the same way
 * — every setter in `AttributeHolder` tests `kGlobalBind` first and writes
 * `global_bind_events_` rather than the maps its path walk reads — and so
 * does web-core, whose `update_global_bind_events` keeps the same index of
 * the elements a global delivery has to visit that [`globalNodes`] is.
 *
 * Native folds both handler kinds into its one global map, where web-core
 * keeps them apart and its `dispatch_global_bind_event` reads both. web-core
 * is the compatibility target, so the kind split below applies to this slot
 * as much as to the other.
 */
const STATIC = 0;
const GLOBAL = 1;

/**
 * Which of a slot's two maps a *handler* selects, decided by what the handler
 * is rather than by its type: a string names a background-thread handler, an
 * object is a worklet. Filing one never disturbs the other, so an element can
 * carry both for one event name and both run.
 *
 * This is the pair native Lynx keeps as `static_events_` beside
 * `lepus_events_` (`AttributeHolder::SetStaticEvent` against
 * `SetWorkletEvent`), and web-core as its cross-thread map beside its
 * run-worklet map — two maps its `__AddEvent` chooses between by `typeof`,
 * clearing both only for a nullish handler.
 *
 * Each map is keyed by event *name* alone, with the dispatch form carried
 * inside the entry, which is native's `insert_or_assign` rather than
 * web-core's (name, type) pair: filing `catchtap` over `bindtap` of the same
 * kind replaces it, form included, and `__GetEvent` answers for the requested
 * form only.
 */
const STRING_HANDLER = 0;
const WORKLET_HANDLER = 1;

/**
 * Where a handle files its `__AddEvent` handlers: at most one per name in
 * each of the two kinds of each of the two slots. On the handle, for the
 * reason the listener lists are.
 */
const handlersSymbol = Symbol('handlers');
interface FiledHandler {
  type: string;
  name: string;
  handler: unknown;
}
/** One slot's two kinds, indexed by [`STRING_HANDLER`, `WORKLET_HANDLER`]. */
type HandlerKinds = [Map<string, FiledHandler>, Map<string, FiledHandler>];
/** Both slots, indexed by [`STATIC`, `GLOBAL`]. */
type HandlerMaps = [HandlerKinds, HandlerKinds];

/**
 * The kinds bits a registration reports to the host, the document listener
 * table's: which passes of a dispatch it runs in. `listenerOpened(node, name,
 * kinds)` carries their union for one (element, name).
 *
 * - `KIND_BUBBLE`: the bubble list of `__AddEventListener`, and `bindEvent`
 *   and `catchEvent`, which run at the target and on the bubble pass.
 * - `KIND_CAPTURE`: the capture list, and `capture-bind` and
 *   `capture-catch`, which run on the capture pass.
 * - `KIND_GLOBAL`: `global-bindEvent`, heard for every event of its name on
 *   any path.
 */
const KIND_BUBBLE = 1;
const KIND_CAPTURE = 2;
const KIND_GLOBAL = 4;

/**
 * The list callbacks `__CreateList` and `__UpdateListCallbacks` file.
 *
 * Their consumer is `__SetAttribute(element, "update-list-info", …)`, which
 * reads them out of the handle it is given — see [`updateListInfo`]. They
 * live on the handle because the list element is what a card names them for,
 * and they are retained rather than dropped because a callback dropped at
 * `__CreateList` time cannot be recovered later: the card hands each over
 * exactly once.
 *
 * **Read at service time, not at the call.** ReactLynx's
 * `ListUpdateInfoRecording.flush` writes the operations first and files the
 * callbacks immediately after, so the pair a given batch runs against is the
 * one in place when the microtask drains, never the one in place when the
 * attribute was written.
 */
const listCallbacksSymbol = Symbol('listCallbacks');
interface ListCallbacks {
  componentAtIndex: unknown;
  enqueueComponent: unknown;
  componentAtIndexes: unknown;
}
const datasetSymbol = Symbol('dataset');
const datasetVersionSymbol = Symbol('datasetVersion');
const idSymbol = Symbol('id');
const attributeValuesSymbol = Symbol('attributeValues');

/**
 * Set on a `frame` element's handle, which is what makes its `src` a load:
 * on the handle rather than in a `WeakSet`, like every other per-handle
 * fact here.
 */
const frameSymbol = Symbol('frame');

/**
 * Set on a handle while it has this file's own exposure record listener
 * filed ([`syncExposureListener`]), with whether the last record that
 * listener heard for it had the element appear.
 */
const exposureSymbol = Symbol('exposure');
interface ExposureState {
  exposed: boolean;
}

function valuesOf(
  element: unknown,
  key: typeof datasetSymbol | typeof attributeValuesSymbol,
): Map<string, unknown> {
  nodeIdOf(element);
  const handle = element as Handle;
  return handle[key] ??= new Map();
}

// Native keeps typed attribute/dataset values separately from DOM strings.
// The typed value is what readback answers (`__GetDataset`, `fields`, an
// event's `dataset`); the string on the node is what a selector matches.
// A string attribute value is the node's string itself, so `__SetAttribute`
// keeps one only where a reader takes it without asking the host
// ([`keepsAttributeString`]).
// Copy containers at assignment, retaining local functions as local values;
// fields() filters function attributes and the BTS transport structure-clones
// the remaining result. Assigning an attribute is not a cross-realm operation.
function copyElementValue<T>(value: T, copies = new Map<object, unknown>()): T {
  if (value === null || typeof value !== 'object') return value;
  if (copies.has(value)) return copies.get(value) as T;
  const result = Array.isArray(value) ? new Array(value.length) : {};
  copies.set(value, result);
  for (const key of Object.keys(value)) {
    Object.defineProperty(result, key, {
      value: copyElementValue(Reflect.get(value, key), copies),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return result as T;
}

/**
 * The handles of a handle's children: an unordered strong set, which is what
 * keeps a connected element's handle from being collected under it.
 *
 * Membership only. Order is the native tree's, and the six tree mutations
 * that maintain this set never touch it — mirroring it here would be a second
 * answer to a question the host already answers, and the two could disagree.
 *
 * Created on first use, because most elements are leaves.
 */
const ownedChildrenSymbol = Symbol('ownedChildren');
type OwnedChildren = Set<Handle>;

/**
 * The node id of the handle whose [`ownedChildren`] holds this one.
 *
 * A number rather than the handle itself: a strong link back would make every
 * parent/child pair a reference cycle, and a cycle is freed only by a
 * collection, where an unreachable subtree of one-way links is freed by
 * reference counting the moment script lets go of its root. Resolved through
 * [`handlesByNodeId`], which is weak, so an owner whose handle has died reads
 * as no owner at all — see the header.
 */
const ownerSymbol = Symbol('owner');

/**
 * The kinds the host was last told this handle registered, per event name
 * ([`reconcile`]): what a registration change is compared against, so a
 * second handler of a form already reported crosses nothing.
 *
 * Created on first registration. Most elements never get one. The
 * collection that frees the element does not read it: what it prunes is
 * found by the node id it is handed (see [`registry`]).
 */
const kindsSymbol = Symbol('kinds');

/**
 * A handle as this file sees it: the node id, plus whatever it has filed
 * on the handle under its own symbols.
 */
interface Handle {
  readonly [nodeIdSymbol]: number;
  [listenersSymbol]?: ListenerLists;
  [handlersSymbol]?: HandlerMaps;
  [kindsSymbol]?: Map<string, number>;
  [listCallbacksSymbol]?: ListCallbacks;
  [datasetSymbol]?: Map<string, unknown>;
  [datasetVersionSymbol]?: number;
  [idSymbol]?: string | null;
  [attributeValuesSymbol]?: Map<string, unknown>;
  [ownedChildrenSymbol]?: OwnedChildren;
  [ownerSymbol]?: number | undefined;
  [frameSymbol]?: true;
  [exposureSymbol]?: ExposureState;
  [placeholderSymbol]?: true | undefined;
  [placeholderCountSymbol]?: number;
  [lazyCellsSymbol]?: true | undefined;
  [unansweredSymbol]?: true | undefined;
}

function listenersOf(handle: Handle): ListenerLists | undefined {
  return handle[listenersSymbol];
}

function handlersOf(handle: Handle): HandlerMaps | undefined {
  return handle[handlersSymbol];
}

/**
 * The five Lynx page switches a document is built with, as the boot module
 * is written with them.
 *
 * The host writes them into the boot module as boolean literals; the boot
 * module reads `enableJSDataProcessor` out of the record for the MTS runtime
 * and hands the whole record to the constructor below.
 */
export interface PageConfig {
  /** Whether elements default to `display: linear`. */
  readonly defaultDisplayLinear: boolean;
  /** Whether elements default to visible overflow. */
  readonly defaultOverflowVisible: boolean;
  /** Whether author CSS selector matching is enabled. */
  readonly enableCssSelector: boolean;
  /** Whether page data reaches BTS without the MTS processor running. */
  readonly enableJSDataProcessor: boolean;
  /**
   * Whether a `text` inside a `view` takes the view's `color` and
   * `text-decoration`: the page's `enableCSSInheritance`.
   */
  readonly enableCssInheritance: boolean;
}

function nodeIdOf(handle: unknown): number {
  return (handle as Handle)[nodeIdSymbol];
}

const EMPTY_ARRAY_BUFFER = new ArrayBuffer(0);

function packElementIds(
  functionName: string,
  handles: unknown[],
  argIndex: number,
): ArrayBuffer {
  if (handles.length === 0) return EMPTY_ARRAY_BUFFER;
  const ids = new Float64Array(handles.length);
  for (let i = 0; i < handles.length; i += 1) {
    const id = nodeIdOf(handles[i]);
    if (typeof id !== 'number') {
      throw new TypeError(
        `${functionName} expects a number for argument ${argIndex}`,
      );
    }
    ids[i] = id;
  }
  return ids.buffer;
}

/**
 * The attribute a dataset key is reflected under: `data-<key>`, the key
 * spelled as it was given except that ASCII uppercase is lowered.
 *
 * web-core writes `data-${key}` through `Element.setAttribute`
 * (`createElementAPI.ts:481-492`, `dataset_apis.rs:44-49`), which lowercases
 * the name of an HTML element's attribute, and a selector's attribute name is
 * lowercased the same way before it is compared — by a browser and by this
 * document's selector engine alike. So `fooBar` is `data-foobar`, and both
 * `[data-fooBar]` and `[data-foobar]` match it. No camelCase-to-kebab
 * conversion happens: a dataset key is not a `DOMStringMap` name.
 */
function datasetAttributeName(key: string): string {
  return `data-${key.replace(/[A-Z]/g, (letter) => letter.toLowerCase())}`;
}

/**
 * The text a dataset value is reflected as, or null for a value that is
 * reflected as no attribute.
 *
 * web-core's `__AddDataset` rule (`createElementAPI.ts:481-492`), which is
 * the member a compiled `data-*` JSX attribute reaches: a falsy value — null,
 * undefined, `false`, `0`, `NaN`, `""` — has no attribute, an object is its
 * JSON text, and anything else is its string. A value JSON cannot carry (a
 * cycle, a BigInt inside it) is the empty string, so the attribute is still
 * present: the typed store accepts such a value, so reflecting it does not
 * throw either.
 */
function datasetAttributeText(value: unknown): string | null {
  if (!value) return null;
  if (typeof value !== 'object') return String(value);
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return '';
  }
}

/**
 * One computed CSS value, as CSS Typed OM's base class and nothing more.
 *
 * The host serializes every value it reports, so this holds that text and
 * answers it from `toString()`. None of the numeric subclasses
 * (`CSSUnitValue`, `CSSKeywordValue`, ...) and no `CSSStyleValue.parse`: a
 * typed model would have to be minted from text that was computed from a
 * typed model on the other side of the boundary, and nothing in this runtime
 * consumes one.
 */
export class CSSStyleValue {
  readonly #text: string;

  constructor(text: string) {
    this.#text = text;
  }

  toString(): string {
    return this.#text;
  }
}

/** The read-only `StylePropertyMapReadOnly` shape [`__WebCoreWasmComputedStyleMap`] answers. */
export interface ComputedStyleMap {
  readonly size: number;
  get(name: unknown): CSSStyleValue | undefined;
  getAll(name: unknown): CSSStyleValue[];
  has(name: unknown): boolean;
  entries(): IterableIterator<[string, CSSStyleValue[]]>;
  keys(): IterableIterator<string>;
  values(): IterableIterator<CSSStyleValue[]>;
  forEach(
    callback: (
      values: CSSStyleValue[],
      name: string,
      map: ComputedStyleMap,
    ) => void,
    thisArg?: unknown,
  ): void;
  [Symbol.iterator](): IterableIterator<[string, CSSStyleValue[]]>;
}

/**
 * One callback slot as it is called: web-core reaches both through `?.`, so
 * a nullish slot is a call that does not happen rather than a refusal.
 */
type ListCallback = ((...args: unknown[]) => unknown) | null | undefined;

/**
 * Set on a handle minted for a list's placeholder ([`mintPlaceholder`]): a
 * `list-item` the host inserted (`createPlaceholders`) where
 * `componentAtIndex` has not built the cell yet. A placeholder script was
 * never handed has no handle to carry it; its id is in
 * [`handlelessPlaceholders`] instead.
 */
const placeholderSymbol = Symbol('placeholder');

/** On a list's handle: how many placeholders the list holds. */
const placeholderCountSymbol = Symbol('placeholderCount');

/** On a list's handle: the list carries [`LAZY_CELLS_ATTRIBUTE`]. */
const lazyCellsSymbol = Symbol('lazyCells');

/** On a list's handle: the list carries [`LIST_UNANSWERED_ATTRIBUTE`]. */
const unansweredSymbol = Symbol('unanswered');

/**
 * Written onto a list the first time a batch inserts placeholders into it,
 * and never removed: the UA sheet's rules for a list whose cells are built
 * lazily key on it (`web-core-engine/src/lynx/list.rs`). A built
 * cell there carries no size estimate, because it is built only once its
 * placeholder is relevant and so is laid out at its own size in the next
 * commit; a list whose cells a card appends itself keeps the estimate for
 * every cell. Written before the first placeholder goes in, so setting it
 * restyles no cell.
 */
const LAZY_CELLS_ATTRIBUTE = 'l-lazy-cells';

/**
 * Attribute placed on unbuilt placeholder `<list-item>` elements so UA CSS
 * distinguishes placeholders from empty built `<list-item />` cells
 * (`web-core-engine/src/lynx/list.rs`). The host's
 * `createPlaceholders` writes it on each placeholder it creates.
 */
const LIST_PLACEHOLDER_ATTRIBUTE = 'l-list-placeholder';

/**
 * Written onto a list by [`buildCell`] the first time its `componentAtIndex`
 * answers no number or throws, and never removed. The UA sheet holds a
 * placeholder at its estimate with size containment only under a list
 * without it (`web-core-engine/src/lynx/list.rs`), so under it a
 * revealed placeholder collapses to 0, as before placeholders were
 * size-contained, and the relevance region reaches the placeholders after
 * it in the same commit: each of them is asked for its cell in turn.
 * ReactLynx's `<list-item defer>` is such a cell: its `componentAtIndex`
 * answers `undefined` (a `Promise` in ReactLynx's test build), throws when
 * asked again while the item is pending, and, once the background thread
 * has rendered the item, appends the cell to the list itself.
 *
 * It is the list's and not the placeholder's: a mark on each placeholder
 * leaves the ones after it size-contained, so each would be revealed at its
 * estimate, asked for its cell and marked before it collapsed, and a list
 * whose items all defer would be revealed one region per commit and
 * delivery. Under the list's mark a commit reveals one region per relevance
 * pass, up to the pass limit.
 */
const LIST_UNANSWERED_ATTRIBUTE = 'l-list-unanswered';

/**
 * css-contain-2 §4.4's event, which tells this file a placeholder stopped
 * skipping.
 */
const CONTENT_VISIBILITY_EVENT = 'contentvisibilityautostatechange';

/**
 * The platform info a placeholder carries as attributes: the keys
 * ReactLynx writes onto a built cell's element (`platformInfoAttributes` in
 * `snapshot/snapshot/platformInfo.ts`, less `reuse-identifier` and
 * `recyclable`, which it never writes). They are what sizes and places a
 * cell before it is built — `estimated-main-axis-size-px` its
 * `contain-intrinsic-size`, `full-span` and the sticky pair its placement —
 * and `item-key`, which `scrollToPosition` and `getVisibleCells` read.
 *
 * `item-key`, which every ReactLynx cell carries, crosses with the
 * placeholder in `createPlaceholders`; the rest, which few carry, are
 * written after it, in this order.
 */
const ITEM_KEY_ATTRIBUTE = 'item-key';
const PLACEHOLDER_ATTRIBUTES = [
  'full-span',
  'sticky-top',
  'sticky-bottom',
  'estimated-height',
  'estimated-height-px',
  'estimated-main-axis-size-px',
] as const;

/**
 * The most placeholders one `createPlaceholders` call creates. Each crosses
 * as an argument of its own, its item key, and an engine limits how many arguments a
 * call takes.
 */
const PLACEHOLDER_BATCH = 16384;

/** An `insertAction` entry's fields, or undefined for an entry with none. */
function platformInfoOf(action: unknown): Record<string, unknown> | undefined {
  return typeof action === 'object' && action !== null
    ? action as Record<string, unknown>
    : undefined;
}

/**
 * One `createPlaceholders` call's share of a batch's `insertAction`
 * entries, read out of them ([`readPlaceholders`]) as numbers and strings.
 * `attributes` holds the platform info besides the key as `at, name, value`
 * runs, `at` an index into `keys`.
 */
interface PlaceholderChunk {
  positions: Float64Array<ArrayBuffer>;
  keys: (string | null)[];
  attributes: (number | string)[];
}

/**
 * Reads every field of a batch's `insertAction` entries that a placeholder
 * takes, converted to what the host is handed, before any placeholder is
 * created. An entry is the card's object: a read or a conversion can run
 * card code (a getter, a `Proxy`, a `toString`), and that code may read or
 * change the list. Run here, it finds the list and
 * [`handlelessPlaceholders`] agreeing, and a throw from it leaves both as
 * they were.
 */
function readPlaceholders(insertions: unknown[]): PlaceholderChunk[] {
  const count = insertions.length;
  const chunks: PlaceholderChunk[] = [];
  for (let start = 0; start < count; start += PLACEHOLDER_BATCH) {
    const end = Math.min(start + PLACEHOLDER_BATCH, count);
    const positions = new Float64Array(end - start);
    const keys: (string | null)[] = new Array(end - start);
    const attributes: (number | string)[] = [];
    for (let at = start; at < end; at += 1) {
      const action = insertions[at];
      positions[at - start] = Number(
        (action as { position?: unknown })?.position,
      );
      const info = platformInfoOf(action);
      const key = info?.[ITEM_KEY_ATTRIBUTE];
      keys[at - start] = key === undefined || key === null ? null : String(key);
      if (info === undefined) {
        continue;
      }
      for (const name of PLACEHOLDER_ATTRIBUTES) {
        const value = info[name];
        if (value !== undefined && value !== null) {
          attributes.push(at - start, name, String(value));
        }
      }
    }
    chunks.push({ positions, keys, attributes });
  }
  return chunks;
}

/**
 * How many children before or after a revealed cell [`fillAround`] looks
 * through for a built sibling to size its run by, in each direction.
 */
const FILL_REFERENCE_REACH = 64;

/**
 * How many children past the revealed cell a `span` of px covers at `size`
 * px each, the revealed cell's own `size` taken off; 0 for a span the cell
 * already covers or one that is not a number.
 */
function runLength(span: number, size: number): number {
  const count = Math.ceil((span - size) / size);
  return Number.isFinite(count) && count > 0 ? count : 0;
}

/**
 * The structured properties of web-core's custom elements, by tag: each
 * property name a non-primitive value is assigned to rather than stringified,
 * mapped to the attribute that property writes the value's JSON text to.
 *
 * web-core's `setElementPropertyOrAttribute`
 * (`web-core/ts/client/mainthread/utils/setElementPropertyOrAttribute.ts:15-24`)
 * assigns a value that is not a string, number or boolean to the element's
 * property of that name when the element has one, and writes `String(value)`
 * to the attribute otherwise. Of the web elements, only `x-markdown` has such
 * a property for a structured value: its `markdown-style` and
 * `markdownStyle` setters write `JSON.stringify(value)` to the
 * `markdown-style` attribute (`web-elements/src/elements/XMarkdown/XMarkdown.ts:220-243`,
 * `serializeMarkdownStyle` in `XMarkdownAttributes.ts:467-472`). Its
 * `content-range` has no property, so an array there is stringified as any
 * other value is: `[0, 10]` becomes `"0,10"`, the `"start,end"` form its
 * attribute handler reads (`XMarkdownAttributes.ts:1203-1230`).
 *
 * `markdown`, native's tag for the same component, which web-core does not
 * register, has the same properties: native hands its component the object
 * itself, and the one component behind both tags here reads JSON text.
 *
 * A `frame` has two more, `data` and `global-props`, each of which
 * ReactLynx passes as the object itself. web-core's frame is a nested
 * `lynx-view`, whose `data` and `global-props` setters take an object or its
 * JSON text (`web-core/ts/client/mainthread/LynxView.ts:333-379`, the
 * `globalProps`, `initData` and `data` properties); native's
 * `FrameElement::SetAttribute` keeps a shallow copy of the value under the
 * same two names (`lynx/core/renderer/dom/fiber/frame_element.cc:52-101`).
 * Here the attribute holds the JSON text, which is also what `frame.ts`
 * hands the nested card: that card runs in another realm, and only a
 * primitive crosses into it.
 */
const STRUCTURED_PROPERTIES: ReadonlyMap<string, ReadonlyMap<string, string>> =
  (() => {
    const markdown = new Map([
      ['markdown-style', 'markdown-style'],
      ['markdownStyle', 'markdown-style'],
    ]);
    const frame = new Map([
      ['data', 'data'],
      ['global-props', 'global-props'],
    ]);
    return new Map([['x-markdown', markdown], ['markdown', markdown], [
      'frame',
      frame,
    ]]);
  })();

/**
 * Every name some tag has a structured property by: only a write under one
 * of these asks the host for the element's tag.
 */
const STRUCTURED_PROPERTY_NAMES: ReadonlySet<string> = new Set(
  STRUCTURED_PROPERTIES.values().flatMap(properties => properties.keys()),
);

/**
 * Whether `__SetAttribute` keeps a string value under `name` as well as
 * writing it to the node: a `data-*` attribute, which an event's `dataset`
 * is built from without asking the host ([`datasetOf`]), and the
 * `exposure-id`, which [`wantsExposureRecords`] reads. Every other reader of
 * the kept values (`fields`' `name` and `attribute`) asks the host for a name
 * with none kept, and the host answers the same string.
 */
function keepsAttributeString(name: string): boolean {
  return name.startsWith('data-') || name === EXPOSURE_ID;
}

/** One UI method's answer: the status shape every `invoke` path reports. */
interface InvokeResult {
  code: number;
  data: unknown;
}

/** `callback` for a result that may be a promise: it runs, once, when that settles. */
function whenSettled(callback: (result: InvokeResult) => void) {
  return (result: InvokeResult | Promise<InvokeResult>): void => {
    if (result instanceof Promise) void result.then(callback);
    else callback(result);
  };
}

/** The UI method a `canvas` answers over the canvas members, not the host's method table. */
const TRANSFER_CONTROL = 'transferControlToOffscreen';

/**
 * The `{boundingRect, boxes}` of `getTextBoundingRect` and
 * `setTextSelection` from their leading fields — the box count, then
 * `left`, `top`, `width`, `height` per box — and the fields after the
 * boxes. `boundingRect` is the boxes' union, as iOS's `CGRectUnion` builds
 * it (`LynxUIText.m:867-887`), so one box is its own union.
 */
function textBoxes(fields: string[]) {
  const count = Number(fields[0] ?? 0);
  const boxes = [];
  for (let box = 0; box < count; box++) {
    const [left = 0, top = 0, width = 0, height = 0] = fields
      .slice(1 + box * 4, 5 + box * 4)
      .map(Number);
    boxes.push({
      left,
      top,
      right: left + width,
      bottom: top + height,
      width,
      height,
    });
  }
  let boundingRect = boxes[0]
    ?? { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  for (const box of boxes.slice(1)) {
    const left = Math.min(boundingRect.left, box.left);
    const top = Math.min(boundingRect.top, box.top);
    const right = Math.max(boundingRect.right, box.right);
    const bottom = Math.max(boundingRect.bottom, box.bottom);
    boundingRect = {
      left,
      top,
      right,
      bottom,
      width: right - left,
      height: bottom - top,
    };
  }
  return {
    boundingRect: { ...boundingRect },
    boxes,
    rest: fields.slice(1 + count * 4),
  };
}

// web-core's `AnimationOperation`: what an element animation call does with
// the animation its name files.
const ANIMATION_START = 0;
const ANIMATION_PLAY = 1;
const ANIMATION_PAUSE = 2;
const ANIMATION_CANCEL = 3;
const ANIMATION_FINISH = 4;

type EffectTimingArguments = [
  duration: number,
  delay: number,
  iterations: number,
  direction: string,
  fill: string,
  easing: string,
];

/**
 * WebIDL's conversion of `Element.animate()`'s `options`, a duration or a
 * `KeyframeAnimationOptions` dictionary, to the six members the host reads.
 * A `duration` string other than `"auto"` is NaN, which the host refuses as
 * web-animations-1 does; `id`, `endDelay`, `iterationStart`, `composite` and
 * anything else the dictionary carries are not read.
 */
function effectTimingArguments(options: unknown): EffectTimingArguments {
  if (options === undefined || options === null) {
    return [0, 0, 1, 'normal', 'auto', 'linear'];
  }
  if (typeof options !== 'object' && typeof options !== 'function') {
    return [Number(options), 0, 1, 'normal', 'auto', 'linear'];
  }
  const read = (name: string): unknown => Reflect.get(options, name);
  const duration = read('duration');
  const delay = read('delay');
  const iterations = read('iterations');
  const direction = read('direction');
  const fill = read('fill');
  const easing = read('easing');
  return [
    duration === undefined || duration === 'auto'
      ? 0
      : typeof duration === 'number'
      ? duration
      : NaN,
    delay === undefined ? 0 : Number(delay),
    iterations === undefined ? 1 : Number(iterations),
    direction === undefined ? 'normal' : String(direction),
    fill === undefined ? 'auto' : String(fill),
    easing === undefined ? 'linear' : String(easing),
  ];
}

/** A keyframe object's members other than its property values. */
const KEYFRAME_MEMBERS = new Set(['offset', 'easing', 'composite']);

/**
 * The keyframes argument as the host takes it: per keyframe its offset (a
 * number, or `null`), its easing (a string, or `null`), the count of its
 * property pairs and the pairs, each value `String`-converted. The array
 * form crosses as it is written. A property-indexed object (`{opacity: [0,
 * 1]}`) follows web-animations-1's "process a keyframes argument": each
 * property's values are spaced evenly over `[0, 1]` (a single value at 1)
 * only to order and merge them into one keyframe per distinct position, and
 * every keyframe crosses with a `null` offset; then the `offset` member (a
 * list, or one value) gives the keyframes their offsets position by
 * position, and the `easing` member (a list, or one string) gives them
 * their easings, repeated in order when it is shorter. Which property names
 * count, how `null` offsets are computed over the merged keyframes, and the
 * `TypeError` for offsets out of order or outside `[0, 1]` are the host's
 * (`Document::check_animation`). Easings past the last keyframe are not read,
 * where the standard parses them and throws for a malformed one.
 */
function keyframeArguments(keyframes: unknown): (number | string | null)[] {
  const flat: (number | string | null)[] = [];
  if (keyframes === undefined || keyframes === null) return flat;
  if (typeof keyframes !== 'object') {
    throw new TypeError('keyframes must be an object');
  }
  const push = (offset: unknown, easing: unknown, pairs: string[]) => {
    flat.push(
      offset === undefined || offset === null ? null : Number(offset),
      easing === undefined || easing === null ? null : String(easing),
      pairs.length / 2,
      ...pairs,
    );
  };
  if (Symbol.iterator in keyframes) {
    for (const keyframe of keyframes as Iterable<unknown>) {
      if (keyframe === undefined || keyframe === null) {
        push(null, null, []);
        continue;
      }
      if (typeof keyframe !== 'object') {
        throw new TypeError('a keyframe must be an object');
      }
      const record = keyframe as Record<string, unknown>;
      const pairs: string[] = [];
      for (const name of Object.keys(record)) {
        if (!KEYFRAME_MEMBERS.has(name)) pairs.push(name, String(record[name]));
      }
      push(record['offset'], record['easing'], pairs);
    }
    return flat;
  }
  const record = keyframes as Record<string, unknown>;
  const byPosition = new Map<number, string[]>();
  for (const name of Object.keys(record)) {
    if (KEYFRAME_MEMBERS.has(name)) continue;
    const value = record[name];
    const values: unknown[] = Array.isArray(value) ? value : [value];
    values.forEach((entry, index) => {
      const position = values.length === 1 ? 1 : index / (values.length - 1);
      const pairs = byPosition.get(position) ?? [];
      pairs.push(name, String(entry));
      byPosition.set(position, pairs);
    });
  }
  const list = (member: unknown): unknown[] =>
    member === undefined ? [] : Array.isArray(member) ? member : [member];
  const offsets = list(record['offset']);
  const easings = list(record['easing']);
  [...byPosition.keys()].sort((a, b) => a - b).forEach((position, index) => {
    push(
      index < offsets.length ? offsets[index] : null,
      easings.length === 0 ? null : easings[index % easings.length],
      byPosition.get(position)!,
    );
  });
  return flat;
}

/**
 * web-core's `mapTimingOptions`: the main-thread PAPI reads the CSS-shaped
 * names `iterationCount`, `fillMode` and `timingFunction`, and passes
 * `duration`, `delay` and `direction` through, before `Element.animate()`
 * sees them. Every other name, `iterations` and `easing` among them, is not
 * read, as web-core reads none.
 */
function mapTimingOptions(
  options: unknown,
): Record<string, unknown> | undefined {
  if (!options) return undefined;
  const source = options as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  if ('duration' in source) result['duration'] = Number(source['duration']);
  if ('delay' in source) result['delay'] = Number(source['delay']);
  if ('direction' in source) result['direction'] = source['direction'];
  if ('iterationCount' in source) {
    result['iterations'] = source['iterationCount'] === 'infinite'
      ? Infinity
      : Number(source['iterationCount']);
  }
  if ('fillMode' in source) result['fill'] = source['fillMode'];
  if ('timingFunction' in source) result['easing'] = source['timingFunction'];
  return result;
}

/**
 * The pass a `__AddEvent` type is delivered in. Lynx's four path-walking
 * forms collapse onto the two passes over the path: the `capture-` pair is
 * the capture pass, `bindEvent`/`catchEvent` the bubble pass.
 * `global-bindEvent` is not one of them and never reaches this — it is filed
 * in the `GLOBAL` slot, whose whole content is the pass after both.
 */
function phaseOfType(type: string): 0 | 1 {
  return type === CAPTURE_BIND || type === CAPTURE_CATCH ? CAPTURE : BUBBLE;
}

/**
 * Whether a type ends the walk after its node. Both `catch` forms do, and
 * they do it because of what they are: native Lynx decides from the
 * registration's existence, not from what its handler did or whether one
 * ran at all.
 */
function isCatchType(type: string): boolean {
  return type === CATCH_EVENT || type === CAPTURE_CATCH;
}

/**
 * One element's four handler maps — two kinds in each of two slots — created
 * on demand.
 */
function handlersFor(handle: Handle): HandlerMaps {
  let maps = handlersOf(handle);
  if (maps === undefined) {
    maps = [[new Map(), new Map()], [new Map(), new Map()]];
    handle[handlersSymbol] = maps;
  }
  return maps;
}

/**
 * The kinds of everything registered on this handle for `name`, as the
 * host's listener table takes them: the closures of either pass, and the
 * handlers of both kinds in both `__AddEvent` slots, each by its form. `0`
 * is nothing registered.
 */
function kindsOf(handle: Handle, name: string): number {
  let kinds = 0;
  const lists = listenersOf(handle)?.get(name);
  if (lists !== undefined) {
    if (lists[BUBBLE].length > 0) kinds |= KIND_BUBBLE;
    if (lists[CAPTURE].length > 0) kinds |= KIND_CAPTURE;
  }
  const maps = handlersOf(handle);
  if (maps !== undefined) {
    for (const kind of maps[STATIC]) {
      const filed = kind.get(name);
      if (filed !== undefined) {
        kinds |= phaseOfType(filed.type) === CAPTURE
          ? KIND_CAPTURE
          : KIND_BUBBLE;
      }
    }
    if (maps[GLOBAL].some((kind) => kind.has(name))) kinds |= KIND_GLOBAL;
  }
  return kinds;
}

/**
 * Reconciles what the host and this realm's global-bind registry know of one
 * (handle, name) against everything registered on that handle now. Every
 * registration change calls it, and it is the only place a registration
 * reaches the host.
 *
 * The host keeps the document's listener table: per element and name, which
 * realm listens in which passes ([`kindsOf`]). It is told on a change of
 * that answer alone, so a second handler of a form already reported crosses
 * nothing: `listenerOpened(node, name, kinds)` when the kinds become
 * non-zero or change — the host replaces what it had for this element, name
 * and realm, so a `global-bindEvent` filed beside a `bindEvent` reports the
 * union again — and `listenerClosed(node, name)` when they drop to zero.
 * What the host does with the table is its own: which realms a dispatch
 * calls and where, which names the view listens for, whether a component's
 * event is produced at all, and whether an element is detected for
 * exposure, which its `web-core-wasm:exposure` row asks for. A change for
 * `uiappear` or `uidisappear` also re-checks that row
 * ([`syncExposureListener`]): a registration of any form for either is one
 * of the two things that make an element want it (native's rule; see the
 * host's `hears_exposure`).
 */
const DISPATCH_BEGIN = 1;
const DISPATCH_END = 2;
const DISPATCH_GLOBAL = 4;

const OUTCOME_STOPPED = 1;
const OUTCOME_IMMEDIATE = 2;
const OUTCOME_REPLAN = 4;

interface OpenDispatch {
  name: string;
  event: DispatchedEvent;
  firstTarget: number | undefined;
  targetNodeId: number;
  targetHandle: Handle | undefined;
  delivered: boolean;
}

/**
 * The listener lists for one element and event name, created on demand.
 */
function listsFor(
  handle: Handle,
  name: string,
): [Registration[], Registration[]] {
  let byName = listenersOf(handle);
  if (byName === undefined) {
    byName = new Map();
    handle[listenersSymbol] = byName;
  }
  let lists = byName.get(name);
  if (lists === undefined) {
    lists = [[], []];
    byName.set(name, lists);
  }
  return lists;
}

/**
 * [`addEvent`]'s filing alone, without the [`reconcile`] after it: answers the
 * lower-cased name whose registrations it changed, or undefined for a handler
 * it ignored. Split out so `__SetEvents` can reconcile once, after the whole
 * replacement.
 */
function fileEvent(
  handle: Handle,
  eventType: unknown,
  eventName: unknown,
  handler: unknown,
): string | undefined {
  const type = String(eventType).toLowerCase();
  const name = String(eventName).toLowerCase();
  const slot = type === GLOBAL_BIND ? GLOBAL : STATIC;
  if (handler === null || handler === undefined) {
    const maps = handlersOf(handle);
    if (maps !== undefined) {
      maps[slot][STRING_HANDLER].delete(name);
      maps[slot][WORKLET_HANDLER].delete(name);
    }
  } else if (typeof handler === 'string' || typeof handler === 'object') {
    const kind = typeof handler === 'string' ? STRING_HANDLER : WORKLET_HANDLER;
    const map = handlersFor(handle)[slot][kind];
    map.set(name, { type, name, handler });
  } else {
    // Neither a handler name nor a worklet. web-core's `__AddEvent` matches
    // none of its three branches on such a call and so does nothing at all
    // — it does not file, and it does not clear what the name already held.
    // A callable reaching here is native Lynx's Lepus handler; web-core has
    // no main-thread place to run one and this runtime does not invent one.
    return undefined;
  }
  return name;
}

/** How an event names one element ([`targetInfoForHandle`]). */
interface TargetInfo {
  dataset: Record<string, unknown>;
  id: string | null;
  uid: number;
  elementRefptr: object;
}

/**
 * The event object one dispatch hands every listener it reaches.
 *
 * One object for the whole dispatch, mutated as the passes advance, which is
 * both the standard's model and web-core's (`WASMJSBinding.ts` passes one
 * `LynxCrossThreadEvent` down its per-element loop): a property one listener
 * writes is there for the next. The host's dispatch mints one per dispatch,
 * reachable from nothing afterwards, so a listener that keeps one keeps only
 * it; `__CreateEvent` mints one the script holds and may dispatch more than
 * once. Built by [`newEvent`], which puts the dispatch state under
 * [`dispatchStateSymbol`].
 */
interface DispatchedEvent {
  type: string;
  eventPhase: number;
  target: TargetInfo;
  currentTarget: TargetInfo | null;
  detail: EventDetail;
  // Milliseconds on the view's timeline, which is this engine's time origin
  // — the semantics DOM's `Event.timeStamp` has. Native Lynx reports epoch
  // milliseconds instead.
  timestamp: number;
  // web-core gives every event one, and fills it for `transition*` and
  // `animation*` events alone ([`editingMembers`]); it is empty on every
  // other event. One per dispatch, like the event.
  params: Record<string, unknown>;
  stopPropagation: () => void;
  stopImmediatePropagation: () => void;
  // The three lists a touch event carries; a `tap` or a `longpress` has the
  // first and the last ([`pressMembers`]). Absent — not
  // `undefined`-valued — on every other event, because the transport carries
  // an `undefined`-valued key as one.
  touches?: TouchPointValues[];
  targetTouches?: TouchPointValues[];
  changedTouches?: TouchPointValues[];
  // The W3C `MouseEvent`, `PointerEvent` and `WheelEvent` members a pointer
  // or wheel event carries on itself ([`positionMembers`]); a `tap` or a
  // `longpress` has the four of its point ([`pressMembers`]). Absent on every
  // other event.
  button?: number;
  buttons?: number;
  clientX?: number;
  clientY?: number;
  pageX?: number;
  pageY?: number;
  x?: number;
  y?: number;
  pointerId?: number;
  pointerType?: string;
  // The W3C `KeyboardEvent` members only a key event carries, on the event
  // itself as `KeyboardEvent` and web-core (`createCrossThreadEvent.ts`) put
  // them. Absent on every other event, like the touch lists.
  key?: string;
  code?: string;
  repeat?: boolean;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  // `InputEvent`'s members, on `beforeinput` and `input` alone.
  inputType?: string;
  data?: string | null;
  isComposing?: boolean;
  // `FocusEvent.relatedTarget`, on the four focus events alone.
  relatedTarget?: TargetInfo | null;
  // `ContentVisibilityAutoStateChangeEvent.skipped`, on
  // `contentvisibilityautostatechange` alone.
  skipped?: boolean;
}

/**
 * The Lynx `detail` of one dispatched event.
 *
 * Every key is optional because what it holds depends on the dispatch: the
 * host's extras when it sent any (an `<image>` `load`'s `width`/`height`, a
 * `scroll`'s metrics, whatever names it chose), and otherwise this file's
 * default shaping of the W3C payload — the device position in viewport CSS
 * px for a pointer or touch event, the five exposure keys for `uiappear` or
 * `uidisappear`, nothing for the rest. A key that is not written is absent,
 * not `undefined`-valued: the transport carries an `undefined`-valued key as
 * one. A listener may write into this object; it is minted per dispatch,
 * like the event that carries it.
 */
interface EventDetail
  extends
    Partial<ExposureDetail>,
    Partial<LayoutChangeDetail>,
    Partial<TextLayoutDetail>
{
  x?: number;
  y?: number;
}

/**
 * `layoutchange`'s detail, native's `LayoutChangeDetailEvent`
 * (`lynx/js_libraries/types/types/common/events.d.ts:419`;
 * `LynxUI.m:3790-3802`, `LynxBaseUI.java:1023-1043`): the element's border
 * box in the Lynx view's CSS px, with no transform applied, plus its `id` and
 * `dataset`, which web-core's detail does not carry
 * (`createCrossThreadEvent.ts:111-127`).
 */
interface LayoutChangeDetail {
  id: string;
  dataset: Record<string, unknown>;
  width: number;
  height: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * A `text`'s `layout` detail, native's `TextLayoutEventDetail`
 * (`lynx/js_libraries/types/types/common/events.d.ts:385-398`): the lines
 * its paragraph shows, each as a source range in UTF-16 units with the units
 * a truncation cut removed, and its content box in CSS px.
 */
interface TextLayoutDetail {
  lineCount: number;
  lines: { start: number; end: number; ellipsisCount: number }[];
  size: { width: number; height: number };
}

/** The two Lynx layout events whose `detail` `layoutDetailOf` builds. */
const LAYOUT_CHANGE_EVENT = 'layoutchange';
const TEXT_LAYOUT_EVENT = 'layout';

/**
 * web-core's `ExposureEventDetail` (`ExposureServices.ts:202-208`): an
 * element's node id, which is its Lynx `unique-id`, and the `exposure-id`
 * and `exposure-scene` it is exposed under, each under both spellings
 * web-core reports them by. The id is null for an element that has no
 * `exposure-id`, which only one with a listener can be; the scene is `""`
 * when absent.
 */
interface ExposureDetail {
  'unique-id': number;
  exposureID: string | null;
  exposureScene: string;
  'exposure-id': string | null;
  'exposure-scene': string;
}

/** The two attributes an exposure detail reads off its element. */
const EXPOSURE_ID = 'exposure-id';
const EXPOSURE_SCENE = 'exposure-scene';

function exposureDetail(
  uid: number,
  exposureId: string | null,
  scene: string,
): ExposureDetail {
  return {
    'unique-id': uid,
    exposureID: exposureId,
    exposureScene: scene,
    'exposure-id': exposureId,
    'exposure-scene': scene,
  };
}

/**
 * The detail kinds the host discriminates with, mirroring its own `DETAIL_*`
 * constants (`main/runtime/lib.rs`). One per shape the numbers make, so
 * nothing here branches on the event's name.
 */
const DETAIL_POSITION = 0;
const DETAIL_EMPTY = 2;
const DETAIL_EXPOSURE = 3;
const DETAIL_KEY = 4;
const DETAIL_INPUT = 5;
const DETAIL_COMPOSITION = 6;
const DETAIL_FOCUS = 7;
const DETAIL_CLONED = 8;
const DETAIL_DISPATCHED = 9;
const DETAIL_CONTENT_VISIBILITY = 10;
const DETAIL_ANIMATION = 11;
const DETAIL_PRESS = 12;

/** The modifier bits a key event's last argument carries. */
const MODIFIER_ALT = 1;
const MODIFIER_CTRL = 2;
const MODIFIER_META = 4;
const MODIFIER_SHIFT = 8;

/**
 * The Lynx `detail` the host's extras make: one key per name, with the value
 * the host sent. No rule here knows any name; what the host sends is what a
 * Lynx handler reads (an `<image>` `load`'s `width`/`height`, a `scroll`'s
 * metrics).
 */
function extrasOf(pairs: unknown[]): EventDetail {
  const extras: Record<string, unknown> = {};
  for (let at = 0; at + 1 < pairs.length; at += 2) {
    extras[String(pairs[at])] = pairs[at + 1];
  }
  return extras as EventDetail;
}

/**
 * Where a realm's own page sits in the viewport, in CSS px: `0, 0` for the
 * page realm, whose page is the view, and a frame's border-box origin for
 * that frame's card ([`pageOrigin`]). `x` and `y` — a pointer's, a touch
 * point's, a position `detail`'s — are relative to it, as both references
 * make them lynx-view-local (web-core's `createCrossThreadEvent`, native's
 * frame-local point); `clientX`/`clientY` and `pageX`/`pageY` stay the
 * viewport's.
 */
interface PageOrigin {
  x: number;
  y: number;
}

const VIEW_ORIGIN: PageOrigin = { x: 0, y: 0 };

/**
 * The W3C members a position detail puts on the event object itself, by
 * which shape the host's values make — never by the event's name, save the
 * one `PointerEvent` pair. `clientX`/`clientY` and `pageX`/`pageY` are the
 * viewport CSS px the host sends, which this runtime has no separate page
 * space for; `x`/`y` are the same point relative to the realm's page
 * (`origin`), which is the viewport for the page realm.
 *
 * - A pointer shape (`button` sent): `x`, `y`, `clientX`, `clientY`, `pageX`,
 *   `pageY`, `button` and `buttons` — `MouseEvent`'s, which every event a
 *   pointer produces carries here (`pointer*`, `mouse*`, `click`, `dblclick`),
 *   and a `pointer*` event `PointerEvent`'s `pointerId` and `pointerType`
 *   besides.
 * - A wheel shape (a delta sent): `WheelEvent`'s `deltaX` and `deltaY` with
 *   the same six coordinates — where native Lynx puts them too.
 * - A touch shape: nothing; its three lists carry the points.
 */
function positionMembers(
  name: string,
  values: unknown[],
  origin: PageOrigin,
): Record<string, number | string> | undefined {
  const x = Number(values[0]);
  const y = Number(values[1]);
  const coordinates = {
    x: x - origin.x,
    y: y - origin.y,
    clientX: x,
    clientY: y,
    pageX: x,
    pageY: y,
  };
  if (values[2] !== undefined) {
    return {
      ...coordinates,
      deltaX: Number(values[2]),
      deltaY: Number(values[3]),
    };
  }
  if (values[4] === undefined) {
    return undefined;
  }
  const members: Record<string, number | string> = {
    ...coordinates,
    button: Number(values[4]),
    buttons: Number(values[5]),
  };
  if (name.startsWith('pointer')) {
    members['pointerId'] = Number(values[6]);
    members['pointerType'] = String(values[7]);
  }
  return members;
}

/**
 * The `KeyboardEvent` members one `DETAIL_KEY` dispatch puts on its event:
 * the host's `key` and `code` strings, `repeat`, and the modifier bitmask
 * unpacked into the four standard booleans.
 */
function keyMembers(values: unknown[]): {
  key: string;
  code: string;
  repeat: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
} {
  const modifiers = Number(values[3]);
  return {
    key: String(values[0]),
    code: String(values[1]),
    repeat: values[2] === true,
    altKey: (modifiers & MODIFIER_ALT) !== 0,
    ctrlKey: (modifiers & MODIFIER_CTRL) !== 0,
    metaKey: (modifiers & MODIFIER_META) !== 0,
    shiftKey: (modifiers & MODIFIER_SHIFT) !== 0,
  };
}

/**
 * One entry of a touch event's lists.
 *
 * `clientX`/`clientY` and `pageX`/`pageY` are the viewport CSS px the raw
 * pointer events report, and `x`/`y` the same point relative to the realm's
 * page — web-core's lynx-view-local `x`/`y` rather than native Lynx's
 * element-local — which is the viewport for the page realm and the frame's
 * border box for a frame's card. This runtime has no separate screen space
 * to report. `identifier` is the host's pointer id. `screenX`/`screenY`, `radiusX`/`radiusY`, `force` and `rotationAngle`
 * are recorded gaps, not values withheld.
 */
interface TouchPointValues {
  identifier: number;
  x: number;
  y: number;
  pageX: number;
  pageY: number;
  clientX: number;
  clientY: number;
}

/** The three lists, as the host's flag bitmask names them. */
const TOUCH_ACTIVE = 1;
const TOUCH_TARGET = 2;
const TOUCH_CHANGED = 4;

/**
 * Sorts the host's touch numbers into the three lists, or nothing when the
 * event carries none.
 *
 * Four numbers per point, in order: `identifier`, `x`, `y`, flags. A point in
 * more than one list is one object in each, so
 * `event.touches[0] === event.targetTouches[0]` holds when both name the same
 * finger — nothing observes the identity, and one object per finger is what
 * the lists mean.
 */
function touchLists(numbers: unknown[], origin: PageOrigin): {
  touches: TouchPointValues[];
  targetTouches: TouchPointValues[];
  changedTouches: TouchPointValues[];
} | undefined {
  if (numbers.length === 0) {
    return undefined;
  }
  const touches: TouchPointValues[] = [];
  const targetTouches: TouchPointValues[] = [];
  const changedTouches: TouchPointValues[] = [];
  for (let at = 0; at + 3 < numbers.length; at += 4) {
    const x = Number(numbers[at + 1]);
    const y = Number(numbers[at + 2]);
    const point: TouchPointValues = {
      identifier: Number(numbers[at]),
      x: x - origin.x,
      y: y - origin.y,
      pageX: x,
      pageY: y,
      clientX: x,
      clientY: y,
    };
    const flags = Number(numbers[at + 3]);
    if (flags & TOUCH_ACTIVE) {
      touches.push(point);
    }
    if (flags & TOUCH_TARGET) {
      targetTouches.push(point);
    }
    if (flags & TOUCH_CHANGED) {
      changedTouches.push(point);
    }
  }
  return { touches, targetTouches, changedTouches };
}

/** The `identifier` of the one touch of a press, which no other touch is told from. */
const PRESS_IDENTIFIER = 0;

/**
 * What a `tap` or a `longpress` carries on itself, the union of the two
 * references: native's `touches` and `changedTouches` of one touch, in the form
 * [`touchLists`] gives a touch event's, and web-core's `clientX`, `clientY`,
 * `pageX` and `pageY`, which are the browser's own, from its viewport and its
 * document.
 */
function pressMembers(
  numbers: unknown[],
  origin: PageOrigin,
): Partial<DispatchedEvent> {
  const { touches, changedTouches } = touchLists([
    PRESS_IDENTIFIER,
    numbers[0],
    numbers[1],
    TOUCH_ACTIVE | TOUCH_CHANGED,
  ], origin)!;
  return {
    touches,
    changedTouches,
    clientX: Number(numbers[2]),
    clientY: Number(numbers[3]),
    pageX: Number(numbers[4]),
    pageY: Number(numbers[5]),
  };
}

/**
 * One element as a global exposure record describes it: the background
 * descriptor's shape, `{ dataset, id, uid }`, which is web-core's
 * `generateTargetObject` (`WASMJSBinding.ts:64-74`).
 */
interface ExposureTarget {
  dataset: Record<string, unknown>;
  id: string | null;
  uid: number;
}

/**
 * web-core's `GlobalExposureEvent` (`ExposureServices.ts:229-240`) without
 * its `timestamp`: one element's entry in the list a background `exposure`
 * or `disexposure` listener receives. `main-thread-runtime.ts`'s
 * [`__WebCoreWasmSendExposureRecords`] writes the `timestamp`, one per list it
 * sends.
 */
export interface ExposureRecord extends ExposureDetail {
  dataset: Record<string, unknown>;
  type: string;
  target: ExposureTarget;
  currentTarget: ExposureTarget;
  detail: ExposureDetail;
}

/**
 * The name of the event the host dispatches at an element for each of its
 * exposure records, and the name this file's own listener for them is filed
 * under. No app registers it: the host reserves nothing about the name, and
 * no app knows it.
 */
const EXPOSURE_RECORD_EVENT = 'web-core-wasm:exposure';

/** The two element events an element hears its own exposure by. */
const APPEAR_EVENT = 'uiappear';
const DISAPPEAR_EVENT = 'uidisappear';

/**
 * Whether `handle` wants its exposure records: while its `exposure-id` is
 * non-empty, or while any registration of any form for `uiappear` or
 * `uidisappear` is filed on it. Either is what makes native and web-core
 * detect an element for exposure.
 */
function wantsExposureRecords(handle: Handle): boolean {
  // `__SetAttribute` is the one writer of the attribute, and the text it
  // wrote is the value's string, so the value it kept answers without asking
  // the host.
  const exposureId = handle[attributeValuesSymbol]?.get(EXPOSURE_ID);
  return (exposureId !== undefined && String(exposureId) !== '')
    || kindsOf(handle, APPEAR_EVENT) !== 0
    || kindsOf(handle, DISAPPEAR_EVENT) !== 0;
}

/**
 * The extras the host sends with an [`EXPOSURE_RECORD_EVENT`], which
 * become its `detail`: the `exposure-id` and `exposure-scene` the element
 * was exposed under, copied by the host when the change formed, and whether
 * it appeared. An element observed for its `uiappear` or `uidisappear`
 * listener alone is recorded too, as web-core does, with a null `exposureID`.
 */
interface ExposureRecordDetail {
  exposureID: string | null;
  exposureScene: string;
  appeared: boolean;
}

/**
 * The internal events the host dispatches at a `frame` as it is connected
 * and disconnected — its custom element's `connectedCallback` and
 * `disconnectedCallback` — not bubbling, not composed, with no detail. Each
 * `frame` handle has [`frameConnectionListener`] filed for both from its
 * creation ([`markFrame`]), so the realm that holds the handle is the one
 * the listener table invites, a frame inside a card's tree and a detached
 * frame included. No app files these names: nothing reserves them, and no
 * app knows them.
 */
const FRAME_CONNECTED_EVENT = 'web-core-wasm:frameconnected';
const FRAME_DISCONNECTED_EVENT = 'web-core-wasm:framedisconnected';

/**
 * The standard's `eventPhase` for one step.
 *
 * A step whose target is itself is at-target — crossing a shadow boundary
 * sets the target to the node it crossed to, and nothing else makes the two
 * equal — and both passes visit it. Every other step takes its phase from
 * the pass it belongs to.
 */
function eventPhaseOf(node: number, target: unknown, phase: number): number {
  if (node === target) {
    return AT_TARGET;
  }
  return phase === CAPTURE ? CAPTURING_PHASE : BUBBLING_PHASE;
}

/**
 * The handler of one kind on a path step, or undefined when the one filed
 * belongs to the other pass.
 */
function handlerInPass(
  filed: FiledHandler | undefined,
  phase: 0 | 1,
): FiledHandler | undefined {
  return filed !== undefined && phaseOfType(filed.type) === phase
    ? filed
    : undefined;
}

/**
 * Where an event object keeps the state of its dispatch, which no listener
 * reads: the two stop flags, whether a dispatch of it is running, and, for
 * an event `__CreateEvent` made, what it was created with.
 *
 * A realm-local symbol, and a non-enumerable property, so a background
 * handler's copy ([`backgroundEvent`]) and a listener enumerating the event
 * never see it.
 */
const dispatchStateSymbol = Symbol('dispatchState');

/** What [`dispatchStateSymbol`] holds. */
interface DispatchState {
  /**
   * Whether the rest of the walk is skipped: set by either stop method, and
   * by a `catch` form before its handlers run.
   */
  stopped: boolean;
  /**
   * Whether the rest of the current node's registrations is skipped: set by
   * `stopImmediatePropagation`, cleared as each delivery is aimed.
   */
  immediate: boolean;
  /**
   * Whether a `__DispatchEvent` of this event is running, which is when a
   * second one is refused — DOM's rule for an event whose dispatch flag is
   * set.
   */
  dispatching: boolean;
  /**
   * What `__CreateEvent` made the event with; null for an event the host
   * dispatched, which `__DispatchEvent` refuses, since the realm was never
   * told whether it is composed.
   */
  created: CreatedEvent | null;
}

/**
 * The facts `__CreateEvent` fixed, kept apart from the event's own
 * properties so a listener writing `type` or `timestamp` does not change
 * what a later `__DispatchEvent` of the event asks the host for.
 */
interface CreatedEvent {
  name: string;
  bubbles: boolean;
  composed: boolean;
  timestamp: number;
}

/**
 * A new event object, in no dispatch yet: `eventPhase` `NONE`, no
 * `currentTarget`, and the two stop methods, which set its hidden state.
 * The host's dispatch and `__CreateEvent` both build theirs here.
 */
function newEvent(
  name: string,
  target: DispatchedEvent['target'],
  detail: EventDetail,
  timestamp: number,
  created: CreatedEvent | null,
): DispatchedEvent {
  const state: DispatchState = {
    stopped: false,
    immediate: false,
    dispatching: false,
    created,
  };
  const event: DispatchedEvent = {
    type: name,
    eventPhase: NONE,
    target,
    currentTarget: null,
    detail,
    timestamp,
    params: {},
    stopPropagation: () => {
      state.stopped = true;
    },
    stopImmediatePropagation: () => {
      state.stopped = true;
      state.immediate = true;
    },
  };
  Object.defineProperty(event, dispatchStateSymbol, { value: state });
  return event;
}

/** The hidden state of an event [`newEvent`] built, or undefined for any other value. */
function dispatchStateOf(event: unknown): DispatchState | undefined {
  if (typeof event !== 'object' || event === null) {
    return undefined;
  }
  return (event as { [dispatchStateSymbol]?: DispatchState })[
    dispatchStateSymbol
  ];
}

/** What the PAPI of a card tells the card's runtime, `main-thread-runtime.ts`. */
export interface ElementRuntime {
  __WebCoreWasmPublishEvent(
    componentId: string | undefined,
    handlerName: string,
    event: unknown,
  ): void;
  __WebCoreWasmSendExposureRecords(
    exposure: ExposureRecord[],
    disexposure: ExposureRecord[],
  ): void;
}

/** What a `frame` element of the card does as it changes (`frame.ts`). */
export interface ElementFrames {
  frameSourceChanged(
    handle: object,
    frameId: number,
    src: string | null,
  ): undefined;
  frameDataChanged(
    handle: object,
    name: 'data' | 'global-props',
    json: string | null,
  ): undefined;
  frameConnectionChanged(
    handle: object,
    frameId: number,
    connected: boolean,
  ): undefined;
}

export type ElementPapi = ReturnType<typeof createElementPapi>;

/** The host members the PAPI is written over. */
export type ElementHost = Pick<
  WebCoreWasmNative,
  | 'animateElement'
  | 'attributeNames'
  | 'callElementMethod'
  | 'cancelAnimation'
  | 'canvasDetach'
  | 'canvasTransferControl'
  | 'childElementIds'
  | 'childIndex'
  | 'createDocument'
  | 'createElement'
  | 'createPage'
  | 'createPlaceholders'
  | 'createRawText'
  | 'dispatchEvent'
  | 'dropElement'
  | 'finishAnimation'
  | 'flushElementTree'
  | 'getAttribute'
  | 'getComputedStyleMap'
  | 'insertBefore'
  | 'listenerClosed'
  | 'listenerErrorStop'
  | 'listenerOpened'
  | 'parentNode'
  | 'pauseAnimation'
  | 'playAnimation'
  | 'releaseAnimation'
  | 'releaseElement'
  | 'removeAttribute'
  | 'removeElement'
  | 'replaceElement'
  | 'replaceElements'
  | 'scrollRelevanceSpan'
  | 'setAttribute'
  | 'setCssIds'
  | 'setInlineStyles'
  | 'setInlineStyleProperty'
  | 'queryElementIds'
  | 'swapElement'
  | 'switchExposure'
  | 'tagName'
  | 'timelineMilliseconds'
>;

/**
 * The Element PAPI of one card, over the card's `scope` and `host`. It calls
 * nothing of `runtime`, which is made after it and reads it, until the card
 * runs.
 */
export function createElementPapi(
  scope: object,
  host: ElementHost,
  runtime: ElementRuntime,
  frames: ElementFrames,
) {
  const {
    animateElement,
    attributeNames,
    callElementMethod,
    cancelAnimation,
    canvasDetach,
    canvasTransferControl,
    childElementIds,
    childIndex,
    createDocument,
    createElement,
    createPage,
    createPlaceholders,
    createRawText,
    dispatchEvent,
    dropElement,
    finishAnimation,
    flushElementTree,
    getAttribute,
    getComputedStyleMap,
    insertBefore,
    listenerClosed,
    listenerErrorStop,
    listenerOpened,
    parentNode,
    pauseAnimation,
    playAnimation,
    releaseAnimation,
    releaseElement,
    removeAttribute,
    removeElement,
    replaceElement,
    replaceElements,
    scrollRelevanceSpan,
    setAttribute,
    setCssIds,
    setInlineStyles,
    setInlineStyleProperty,
    queryElementIds,
    swapElement,
    switchExposure,
    tagName,
    timelineMilliseconds,
  } = host;

  /**
   * The node ids holding a `global-bindEvent` handler of either kind, per
   * event name, in registration order — which is delivery order, since no
   * path orders a global registration.
   *
   * A `Set` keeps the position of its first insertion when a member is added
   * again while still present, which is exactly the rule wanted: re-filing a
   * handler on an element already registered must not move it behind the ones
   * that followed it. Ids rather than handles, so this registry cannot be what
   * keeps an element alive; a dead one is skipped at delivery and pruned by
   * the collection that took its handle.
   */
  const globalNodes: Map<string, Set<number>> = new Map();

  /**
   * Marks a `frame` element's handle and files this file's listener for the
   * frame's connection and disconnection on it ([`frameConnectionListener`]).
   */
  function markFrame(handle: object): object {
    const frame = handle as Handle;
    frame[frameSymbol] = true;
    addListener(
      frame,
      FRAME_CONNECTED_EVENT,
      frameConnectionListener,
      undefined,
    );
    addListener(
      frame,
      FRAME_DISCONNECTED_EVENT,
      frameConnectionListener,
      undefined,
    );
    return handle;
  }

  /**
   * The reverse of a handle's `nodeIdSymbol`: dispatch arrives from the host
   * naming a `NodeId`, and the handler store is keyed by handle.
   *
   * Held weakly, and cleared in the same sweep that releases the element, so
   * this index cannot become the reference that keeps a handle — and through
   * it an element — alive. The per-handle stores keep the same rule by living
   * on the handle, and for the same reason: collection stays the only way a
   * handle lets go.
   */
  const handlesByNodeId: Map<number, WeakRef<Handle>> = new Map();

  /**
   * The placeholders no handle names yet, by the node id of their list: the
   * ids of the `list-item`s [`updateListInfo`] had the host create, less the
   * ones script was handed ([`mintPlaceholder`]) and the ones already freed.
   *
   * A placeholder is the engine's, never the card's: the card does not create,
   * name or hold one, and most are replaced or removed without script ever
   * seeing them. A handle for each would cost an object, a `WeakRef`, an entry
   * in [`handlesByNodeId`] and a registry record per row, and a collection to
   * free it after its replacement; an id here costs a set entry, and the
   * replacement frees the element at once ([`releasePlaceholder`]). Keyed by
   * the list's id rather than kept on its handle because the registry's
   * cleanup, which hands the host the ones left when the list goes, runs after
   * that handle is gone. A list holding none has no entry.
   */
  const handlelessPlaceholders: Map<number, Set<number>> = new Map();

  /**
   * Frees the element of a handle that is gone, and gives up what that handle
   * had registered.
   *
   * The host frees that element alone: its element children are unlinked into
   * detached roots for their own handles, and only what no handle could name —
   * the text node a `raw-text` reflects — goes with it. The element cannot
   * still be connected, because a connected element's handle is held by its
   * parent's, up to the permanent page handle. A list's placeholders that never
   * got a handle have none to be held by, so the same call hands the host their
   * ids, and it frees them with the list.
   *
   * Its registrations died with the handle. The host's listener table drops
   * the element's rows itself when it frees the element, so nothing about them
   * crosses; what is pruned here is this realm's own global-bind registry,
   * every name of which the node is filed under. The held value is the node id
   * alone, because the cleanup runs when the handle — and every map on it — is
   * already unreachable, and a held value that reached its target would keep
   * it alive forever, which a `FinalizationRegistry` is specified to reject.
   * No handle is ever unregistered, so none is registered with a token.
   */
  const registry = new FinalizationRegistry(
    (nodeId: number) => {
      handlesByNodeId.delete(nodeId);
      exposureRegistered.delete(nodeId);
      for (const name of globalNodes.keys()) {
        forgetGlobalNode(name, nodeId);
      }
      const placeholders = handlelessPlaceholders.get(nodeId);
      if (placeholders === undefined) {
        dropElement(nodeId);
      } else {
        handlelessPlaceholders.delete(nodeId);
        dropElement(nodeId, Float64Array.from(placeholders).buffer);
      }
    },
  );

  /**
   * The realm's document. Constructing one creates it, and it lives exactly as
   * long as the realm: nothing here releases it, and no registry watches it.
   *
   * The configuration is the constructor's one argument, so the realm decides
   * what the document is built as; the view's own resources — its metrics, its
   * fonts, its style pool and its author stylesheets — stay on the host side and
   * never reach this side. The call never waits: the author stylesheets are
   * mounted by the first `__FlushElementTree`, in listed order.
   *
   * The boot module constructs exactly one, before it loads the card's entry,
   * and its exported binding is what holds the object. A card can reach this
   * class and construct a second one; the host refuses that, and the card's
   * boot fails with the host's message.
   */
  class Document implements Handle {
    /**
     * The document node's id, which `createDocument` answers: what makes the
     * document a handle, so an event the host fires at the document node —
     * the W3C `selectionchange` — reaches the listeners filed on it.
     */
    readonly [nodeIdSymbol]: number;

    constructor(config: PageConfig) {
      const nodeId = createDocument(
        config.defaultDisplayLinear,
        config.defaultOverflowVisible,
        config.enableCssSelector,
        config.enableJSDataProcessor,
        config.enableCssInheritance,
      );
      this[nodeIdSymbol] = nodeId;
      // Indexed as `holdPageRoot` indexes the page, and for its reason: a
      // dispatch at the document node has to find this handle. Never
      // registered for collection, because nothing could collect it: the boot
      // module's exported binding holds it for the realm's life, and the
      // document goes when the realm does.
      documentNodeId = nodeId;
      handlesByNodeId.set(nodeId, new WeakRef<Handle>(this));
    }

    /**
     * `EventTarget.addEventListener`, which a browser's `document` has: the
     * registration identity is [`addListener`]'s, (document, name, callback,
     * capture).
     */
    addEventListener(
      type: string,
      callback: unknown,
      options?: unknown,
    ): undefined {
      return addListener(this, type, callback, options);
    }

    /** `EventTarget.removeEventListener`, by the same identity. */
    removeEventListener(
      type: string,
      callback: unknown,
      options?: unknown,
    ): undefined {
      return removeListener(this, type, callback, options);
    }

    get [Symbol.toStringTag](): string {
      return 'Document';
    }
  }

  /**
   * The document node's id, once this realm constructed its `Document`: the
   * one handle whose node is no element, so [`targetInfo`] and [`datasetOf`]
   * answer it without asking the host's attribute members, which accept a
   * live element alone. Undefined in a realm that constructs none, a frame's
   * child.
   */
  let documentNodeId: number | undefined;

  let pageHandle: Handle | undefined;
  /** The page root `__WebCoreWasmUsePageRoot` chose, which `__CreatePage` answers without asking the host. */
  let pageRootHandle: Handle | undefined;

  function createHandle(nodeId: number): Handle {
    const handle: Handle = { [nodeIdSymbol]: nodeId, [idSymbol]: null };
    handlesByNodeId.set(nodeId, new WeakRef(handle));
    registry.register(handle, nodeId);
    return handle;
  }

  /**
   * The live handle for a node id, or undefined once its handle is gone.
   *
   * A swept-but-not-yet-finalized handle leaves a dead `WeakRef` behind, so
   * the entry is dropped on the way past rather than waiting for the cleanup
   * job that will release the element too.
   *
   * Undefined is an answer only where a node genuinely has nothing to say: a
   * path node with no handle is skipped, since its listeners lived on the
   * handle and went with it. Where a handle is *required* — the target and
   * `currentTarget` of a dispatch, or a query member that must return one
   * (`__GetParent` and its kind, none implemented) — undefined is not an
   * answer. No second handle is ever minted for a node whose first has died,
   * so those must throw: the alternative is the host holding a node no handle
   * names.
   */
  function handleOf(nodeId: number): Handle | undefined {
    const reference = handlesByNodeId.get(nodeId);
    if (reference === undefined) {
      return undefined;
    }
    const handle = reference.deref();
    if (handle === undefined) {
      handlesByNodeId.delete(nodeId);
    }
    return handle;
  }

  /**
   * [`handleOf`] for a node read as an element: the document's handle is
   * none. A walk up the tree from an element ends at the page this way, as it
   * did before the document was a handle, and the host's element members —
   * `tagName`, `childElementIds`, `queryElementIds` — are never handed the
   * document node, which they refuse.
   */
  function elementHandleOf(nodeId: number): Handle | undefined {
    return nodeId === documentNodeId ? undefined : handleOf(nodeId);
  }

  /**
   * The live handle this realm holds for `nodeId`, or undefined: the realm's
   * handle index, and the document's once the realm constructed it. A list's
   * placeholder gets its handle here as it would from a query.
   */
  function __WebCoreWasmHandleOf(nodeId: number): object | undefined {
    return handleOf(nodeId) ?? placeholderHandleOf(nodeId);
  }

  /**
   * The live handle that owns `handle`, or undefined when none does.
   *
   * Undefined is **not** "detached" — see the header. It covers two cases: no
   * owner was ever recorded, and the recorded owner's handle is gone. Only the
   * second is subtle, and what it means is that the owner is unreachable from
   * script and cannot be connected, so nothing this file files under it would
   * ever be read again.
   */
  function ownerOf(handle: unknown): Handle | undefined {
    const owner = (handle as Handle)[ownerSymbol];
    if (owner === undefined) {
      return undefined;
    }
    return handleOf(owner);
  }

  /**
   * Takes `handle` out of its owner's child set, if it has one.
   */
  function disown(handle: unknown): undefined {
    const slots = handle as Handle;
    const owner = slots[ownerSymbol];
    if (owner === undefined) {
      return undefined;
    }
    slots[ownerSymbol] = undefined;
    const parent = handleOf(owner);
    if (parent === undefined) {
      // Its handle is already gone, and its child set with it.
      return undefined;
    }
    parent[ownedChildrenSymbol]?.delete(slots);
    return undefined;
  }

  /**
   * Files `child` in `parent`'s child set, taking it out of whichever set held
   * it before. Called after the native mutation, so a call the host refuses
   * leaves this side exactly as the tree it failed to change.
   */
  function adopt(parent: unknown, child: unknown): undefined {
    disown(child);
    const slots = parent as Handle;
    let owned = slots[ownedChildrenSymbol];
    if (owned === undefined) {
      owned = new Set();
      slots[ownedChildrenSymbol] = owned;
    }
    owned.add(child as Handle);
    (child as Handle)[ownerSymbol] = nodeIdOf(parent);
    return undefined;
  }

  /**
   * Files `child` under the handle for `parentNodeId`, the host's answer for
   * where the child now is.
   *
   * A parent with no live handle is one script has let go of, which cannot be
   * connected, and whose pending `dropElement` will unlink the child anyway:
   * there is no set to file it in and nothing is lost by not having one.
   */
  function adoptUnder(parentNodeId: number, child: unknown): undefined {
    const parent = elementHandleOf(parentNodeId);
    if (parent === undefined) {
      disown(child);
      return undefined;
    }
    adopt(parent, child);
    return undefined;
  }

  /**
   * The handle `__CreatePage` answers: the realm's page root, which is never
   * registered for collection and so never dropped. It is still indexed,
   * because an event whose path reaches the page has to find it.
   */
  function holdPageRoot(nodeId: number): Handle {
    const handle: Handle = { [nodeIdSymbol]: nodeId };
    handlesByNodeId.set(nodeId, new WeakRef(handle));
    return handle;
  }

  function __CreatePage(
    componentID?: unknown,
    componentCSSID?: unknown,
  ): object {
    void componentID;
    void componentCSSID;
    // A frame's realm was handed its nested page before its card ran.
    if (pageRootHandle !== undefined) return pageRootHandle;
    // The page realm's is the document's permanent `page`, minted on the first
    // call; every call still marks it, as the host's `createPage` does.
    const nodeId = createPage();
    pageHandle ??= holdPageRoot(nodeId);
    return pageHandle;
  }

  /**
   * Makes `nodeId` this realm's page root, which every `__CreatePage` answers
   * from now on: `frame-boot.ts` names the nested page of the frame its
   * card renders in (`framePage`) before the card runs. The handle is held by
   * the PAPI and never registered for collection, like the page realm's,
   * so no collection of this realm's ever drops the nested page; the parent's
   * `resetFrame` frees it with the card, after which this realm names it no
   * more. A realm whose page is already chosen refuses.
   */
  function __WebCoreWasmUsePageRoot(nodeId: number): undefined {
    if (pageHandle !== undefined) {
      throw new TypeError('this realm\'s page root is already chosen');
    }
    pageRootHandle = pageHandle = holdPageRoot(nodeId);
    return undefined;
  }

  function __CreateElement(
    tag: unknown,
    parentComponentUniqueID: unknown,
  ): object {
    void parentComponentUniqueID;
    const handle = createHandle(createElement(tag as string));
    return tag === 'frame' ? markFrame(handle) : handle;
  }

  function createTag(tag: string, parentComponentUniqueID: unknown): object {
    void parentComponentUniqueID;
    return createHandle(createElement(tag));
  }

  /**
   * A `frame` element: an element with a shadow root, into which `frame.ts`
   * renders the card its `src` names. Arity 1, as web-core's
   * `CreateFramePAPI = CreateViewPAPI` declares it.
   */
  function __CreateFrame(parentComponentUniqueID: unknown): object {
    return markFrame(createTag('frame', parentComponentUniqueID));
  }

  function __CreateWrapperElement(parentComponentUniqueID: unknown) {
    return createTag('wrapper', parentComponentUniqueID);
  }

  function __CreateText(parentComponentUniqueID: unknown) {
    return createTag('text', parentComponentUniqueID);
  }

  function __CreateImage(parentComponentUniqueID: unknown) {
    return createTag('image', parentComponentUniqueID);
  }

  function __CreateView(parentComponentUniqueID: unknown) {
    return createTag('view', parentComponentUniqueID);
  }

  function __CreateScrollView(parentComponentUniqueID: unknown) {
    return createTag('scroll-view', parentComponentUniqueID);
  }

  function __CreateRawText(text: unknown): object {
    return createHandle(createRawText(text as string));
  }

  /**
   * List construction files the recycling callbacks the same way
   * `__UpdateListCallbacks` does; [`updateListInfo`] is what reads them.
   *
   * The rest parameter is what native declares as arguments 4 and 5: an
   * unused options object and the `componentAtIndexes` callback, which
   * ReactLynx passes here and not only through `__UpdateListCallbacks`. It
   * stays a rest parameter so the reported arity remains web-core's three.
   *
   * @param rest `[info, componentAtIndexes]`
   */
  function __CreateList(
    parentComponentUniqueID: unknown,
    componentAtIndex: unknown,
    enqueueComponent: unknown,
    ...rest: unknown[]
  ): object {
    void parentComponentUniqueID;
    const handle = createHandle(createElement('list'));
    handle[listCallbacksSymbol] = {
      componentAtIndex,
      enqueueComponent,
      componentAtIndexes: rest[1],
    };
    return handle;
  }

  function __AppendElement(parent: unknown, child: unknown): object {
    insertBefore(nodeIdOf(parent), nodeIdOf(child), null);
    adopt(parent, child);
    return child as object;
  }

  function __InsertElementBefore(
    parent: unknown,
    child: unknown,
    reference?: unknown,
  ): object {
    if (reference === child) {
      return child as object;
    }
    insertBefore(
      nodeIdOf(parent),
      nodeIdOf(child),
      reference === undefined || reference === null
        ? null
        : nodeIdOf(reference),
    );
    adopt(parent, child);
    return child as object;
  }

  function __RemoveElement(parent: unknown, child: unknown): object {
    void parent;
    removeElement(nodeIdOf(child));
    disown(child);
    return child as object;
  }

  /**
   * web-core's algorithm: without old children this is a plain append; with
   * them, every old child after the first is detached and the first is
   * replaced in place — under its actual parent, a no-op when detached,
   * exactly `ChildNode.replaceWith`.
   *
   * "Its actual parent" is the host's answer, not the ownership graph's. The
   * graph cannot answer it — a handle script let go of reads as gone while its
   * element is still there and still a parent (see the header) — and choosing
   * a *different native operation* on that reading is how an element with a
   * live handle under a let-go parent would get treated as detached.
   */
  function __ReplaceElements(
    parent: unknown,
    newChildren: unknown,
    oldChildren?: unknown,
  ): undefined {
    const news = Array.isArray(newChildren) ? newChildren : [newChildren];
    const olds =
      !oldChildren || (Array.isArray(oldChildren) && oldChildren.length === 0)
        ? []
        : Array.isArray(oldChildren)
        ? oldChildren
        : [oldChildren];
    const parentId = olds.length === 0 ? nodeIdOf(parent) : 0;
    const newIds = packElementIds('replaceElements', news, 1);
    const oldIds = packElementIds('replaceElements', olds, 2);
    const actualParent = replaceElements(parentId, newIds, oldIds);
    if (olds.length === 0) {
      for (const child of news) {
        adopt(parent, child);
      }
      return undefined;
    }
    for (let index = 1; index < olds.length; index += 1) {
      disown(olds[index]);
    }
    if (actualParent !== null) {
      // Before the adoptions: a new child may be the first old one.
      disown(olds[0]);
      for (const child of news) {
        adoptUnder(actualParent, child);
      }
    }
    return undefined;
  }

  /**
   * The native swap covers the simple case, two distinct attached elements;
   * the degenerate patterns of web-core's transient-marker algorithm are
   * composed here: a self-swap does nothing, a detached operand takes the
   * attached one's place and detaches it, two detached operands are left
   * alone.
   */
  function __SwapElement(childA: unknown, childB: unknown): undefined {
    const a = nodeIdOf(childA);
    const b = nodeIdOf(childB);
    if (a === b) {
      return undefined;
    }
    // Which pattern applies is the host's answer, for the reason
    // `__ReplaceElements` gives. Both parents are read before the swap,
    // because the swap is what exchanges them, and answer the bookkeeping too.
    const parentA = parentNode(a);
    const parentB = parentNode(b);
    if (parentA !== null && parentB !== null) {
      swapElement(a, b);
      adoptUnder(parentB, childA);
      adoptUnder(parentA, childB);
    } else if (parentA !== null) {
      replaceElement(b, a);
      adoptUnder(parentA, childB);
      disown(childA);
    } else if (parentB !== null) {
      replaceElement(a, b);
      adoptUnder(parentB, childA);
      disown(childB);
    }
    return undefined;
  }

  function __ReplaceElement(
    newElement: unknown,
    oldElement: unknown,
  ): undefined {
    if (newElement === oldElement) {
      return undefined;
    }
    // The graph is read for bookkeeping only: it never decides what the host
    // is asked to do, so a stale-looking answer costs a filing, never a
    // different tree. A live owner is always the real parent — the only way an
    // element leaves one without a mutation saying so is that parent being
    // freed, which takes its handle with it.
    const owner = ownerOf(oldElement);
    replaceElement(nodeIdOf(newElement), nodeIdOf(oldElement));
    if (owner !== undefined) {
      adopt(owner, newElement);
    }
    disown(oldElement);
    return undefined;
  }

  const hyphenated = new Map<string, string>();

  /**
   * For an ordinary React-shaped property name, an uppercase letter becomes
   * `-` plus its lowercase form, so `backgroundColor` reaches CSS as
   * `background-color`. Custom-property names are case-sensitive CSS idents,
   * so an authored `--accentColor` must pass through unchanged.
   *
   * A page sets the same few property names on many elements, so each name's
   * result is computed once and kept for the realm's life.
   */
  function hyphenate(name: string): string {
    if (name.startsWith('--')) {
      return name;
    }
    let result = hyphenated.get(name);
    if (result === undefined) {
      result = name.replace(
        /[A-Z]/g,
        (character) => `-${character.toLowerCase()}`,
      );
      hyphenated.set(name, result);
    }
    return result;
  }

  /**
   * web-core's truthiness test, not a null check: an empty class list removes
   * the attribute, which is how ReactLynx clears one.
   */
  function __SetClasses(
    element: unknown,
    classNames: unknown,
  ): undefined {
    const nodeId = nodeIdOf(element);
    if (classNames) {
      setAttribute(nodeId, 'class', String(classNames));
    } else {
      removeAttribute(nodeId, 'class');
    }
    return undefined;
  }

  function idOf(handle: Handle): string | null {
    const cached = handle[idSymbol];
    if (cached !== undefined) {
      return cached;
    }
    const value = getAttribute(nodeIdOf(handle), 'id');
    handle[idSymbol] = value;
    return value;
  }

  function __SetID(element: unknown, id: unknown): undefined {
    const nodeId = nodeIdOf(element);
    if (id) {
      const value = String(id);
      setAttribute(nodeId, 'id', value);
      (element as Handle)[idSymbol] = value;
    } else {
      removeAttribute(nodeId, 'id');
      (element as Handle)[idSymbol] = null;
    }
    return undefined;
  }

  function __GetID(element: unknown): string | null {
    return idOf(element as Handle);
  }

  /**
   * The element's Lynx tag. web-core maps its HTML stand-in back
   * (`x-view` -> `view`); this runtime creates elements under the Lynx tag
   * itself, so the DOM's own local name is already the answer.
   */
  function __GetTag(element: unknown): string {
    return tagName(nodeIdOf(element));
  }

  /**
   * One attribute's value, or null when the element does not carry it.
   *
   * `__GetID` is this member with the name fixed, and both read the cached
   * handle slot (populated lazily on pre-existing host-wrapped handles): an id
   * is an attribute here, not a field beside them.
   */
  function __GetAttributeByName(
    element: unknown,
    name: unknown,
  ): string | null {
    const key = String(name);
    if (key === 'id') {
      return idOf(element as Handle);
    }
    return getAttribute(nodeIdOf(element), key);
  }

  /**
   * Every attribute name the element carries, in the order it acquired them —
   * `getAttributeNames()`' order, and the order `attributes()` reports.
   *
   * `class`, `id` and `style` are in it. They reach the DOM through paths of
   * their own — a class list, an id atom, a parsed declaration block — but each
   * of those paths also writes the attribute itself, so the list this reads is
   * the whole list rather than the leftovers.
   */
  function __GetAttributeNames(element: unknown): string[] {
    return splitRecord(attributeNames(nodeIdOf(element)));
  }

  /**
   * The element's element children, in tree order.
   *
   * Element children, not child nodes: a `raw-text`'s content is a DOM text
   * node, and no handle names it, so reporting it could only ever produce a
   * hole. Filtering to elements is therefore what keeps the "every child has a
   * handle" invariant below true for an ordinary tree rather than a lucky one.
   *
   * A child of a live parent has a live handle: a connected element's handle is
   * held by its parent's, up to the permanent page handle, and the caller had
   * to hold the parent's handle to make this call. So the throw is a statement
   * about the invariant, not a case a card can reach — and it is a throw rather
   * than a hole because minting a second handle for a node whose first has died
   * would leave the host holding a node no handle names. A list's placeholder
   * that has no handle yet is the one child that gets its first here.
   */
  function __GetChildren(element: unknown): object[] {
    const parentNodeId = nodeIdOf(element);
    const ids = new Float64Array(childElementIds(parentNodeId));
    const placeholders = handlelessPlaceholders.get(parentNodeId);
    const children: object[] = new Array(ids.length);
    for (let i = 0; i < ids.length; i += 1) {
      const nodeId = ids[i]!;
      const handle = handleOf(nodeId) ?? (placeholders?.has(nodeId) === true
        ? mintPlaceholder(element as Handle, parentNodeId, placeholders, nodeId)
        : undefined);
      if (handle === undefined) {
        throw new Error(
          `__GetChildren found no live handle for child element ${nodeId}`,
        );
      }
      children[i] = handle;
    }
    return children;
  }

  /**
   * The element's Lynx `unique_id`, which is the same number as its native
   * node id — the handle carries one value and this reads it back, rather
   * than mapping between two id spaces.
   *
   * The one query web-core answers instead of crashing: a falsy or foreign
   * element reports `-1` rather than throwing, which is the contract its
   * callers read. `-1` is safe as the sentinel precisely because real ids
   * are issued from zero upward and never recycled.
   */
  function __GetElementUniqueID(element: unknown): number {
    if (!element) {
      return -1;
    }
    return nodeIdOf(element) ?? -1;
  }

  /**
   * Files one dataset value and reflects it as the element's `data-<key>`
   * attribute, which is what a `[data-<key>]` selector matches — in a
   * `SelectorQuery`, in `__QuerySelector` and in a stylesheet.
   *
   * One host call per key whose reflected text changed, and none otherwise:
   * ReactLynx's spread update hands `__SetDataset` the whole dataset on every
   * update, and an attribute write records a style invalidation whether or not
   * the value moved. The comparison is against the value this store held, not
   * against the node, so a first write of a key always crosses. A `data-*`
   * attribute `__SetAttribute` wrote under the same name in between is
   * therefore left as it is by an equal dataset write, as web-core's
   * `set_dataset` leaves it (`dataset_apis.rs:40-42`).
   */
  function setDatasetValue(
    nodeId: number,
    values: Map<string, unknown>,
    key: string,
    value: unknown,
  ): void {
    const known = values.has(key);
    const previous = values.get(key);
    values.set(key, value);
    if (
      known && previous === value
      && (value === null || typeof value !== 'object')
    ) {
      return;
    }
    const text = datasetAttributeText(value);
    if (known && text === datasetAttributeText(previous)) {
      return;
    }
    if (text === null) {
      removeAttribute(nodeId, datasetAttributeName(key));
    } else {
      setAttribute(nodeId, datasetAttributeName(key), text);
    }
  }

  /**
   * Merges `dataset`'s keys into the element's typed dataset and reflects each
   * as a `data-<key>` attribute ([`setDatasetValue`]).
   *
   * Native `SetDataSet` merges keys; it does not replace or clear prior keys
   * (`attribute_holder.cc:229-234`). web-core replaces the dataset and removes
   * the attribute of every key the new object lacks (`dataset_apis.rs:27-34`).
   * The typed store follows native, and the attributes follow the typed store:
   * a key absent from `dataset` keeps its value and its attribute.
   */
  function __SetDataset(element: unknown, dataset: unknown) {
    if (dataset !== null && typeof dataset === 'object') {
      const values = valuesOf(element, datasetSymbol);
      const nodeId = nodeIdOf(element);
      let changed = false;
      for (const [key, value] of Object.entries(copyElementValue(dataset))) {
        setDatasetValue(nodeId, values, key, value);
        changed = true;
      }
      if (changed) {
        const handle = element as Handle;
        handle[datasetVersionSymbol] = (handle[datasetVersionSymbol] ?? 0) + 1;
      }
    }
  }

  function __GetDataset(element: unknown) {
    return copyElementValue(
      Object.fromEntries((element as Handle)[datasetSymbol] ?? []),
    );
  }

  function __AddDataset(element: unknown, key: string, value: unknown) {
    if (typeof key !== 'string') {
      throw new TypeError('dataset key must be a string');
    }
    const values = valuesOf(element, datasetSymbol);
    setDatasetValue(nodeIdOf(element), values, key, copyElementValue(value));
    const handle = element as Handle;
    handle[datasetVersionSymbol] = (handle[datasetVersionSymbol] ?? 0) + 1;
  }

  /**
   * A string is one complete style-attribute payload and is set verbatim. A
   * record is still a complete replacement, and crosses in one call: the
   * hyphenated names and stringified values are passed directly as alternating
   * string arguments without UTF-16 length framing, and the native side builds
   * the declaration block from empty.
   *
   * The fan-out used to live here, one CSSOM-like `setProperty` per value.
   * That cost one crossing per property *and* made the native side clone and
   * re-serialize the whole block for each one, so an `n`-property record was
   * quadratic. Replacement semantics make the reset implicit: there is no
   * old block to preserve, so there is nothing for the fan-out to mutate.
   *
   * A falsy value removes the attribute. The `rpx`/`vw`/`vh`/`rem` token
   * rewriting web-core performs on the way through has no owner here yet, so
   * declarations reach stylo as authored.
   */
  function __SetInlineStyles(element: unknown, value: unknown): undefined {
    const nodeId = nodeIdOf(element);
    if (!value) {
      removeAttribute(nodeId, 'style');
      return undefined;
    }
    if (typeof value === 'string') {
      setAttribute(nodeId, 'style', value);
      return undefined;
    }
    // Object enumeration order is the declaration order, so shorthand and
    // longhand precedence within the record is kept. An empty or all-nullish
    // record sends no pairs, which leaves an empty `style` attribute
    // — observable, and what web-core's complete-record setter does.
    const args: unknown[] = [nodeId];
    const record = value as Record<string, unknown>;
    for (const key in record) {
      if (!Object.hasOwn(record, key)) continue;
      const declaration = record[key];
      if (declaration === null || declaration === undefined) {
        continue;
      }
      args.push(hyphenate(key), String(declaration));
    }
    setInlineStyles(...(args as [number, ...string[]]));
    return undefined;
  }

  /**
   * Mutates one named CSS property without replacing the remaining block.
   * Empty/nullish values remove it; Stylo owns parsing and invalid-value handling.
   */
  function __AddInlineStyle(
    element: unknown,
    key: unknown,
    value: unknown,
  ) {
    if (typeof key === 'number') {
      throw new TypeError('numeric Lynx CSS property IDs are not supported');
    }
    setInlineStyleProperty(
      nodeIdOf(element),
      String(key),
      value == null ? '' : String(value),
    );
  }

  /**
   * One property's resolved value as text, or the empty string.
   *
   * The key crosses verbatim, which is web-core's contract — it is
   * `getComputedStyle(element).getPropertyValue(key)`, and CSSOM takes CSS
   * names, not IDL ones. So `margin-top` answers and `marginTop` is empty, and
   * so is a shorthand (the host reports longhands and custom properties only)
   * and anything the style system does not know. A non-string key is empty for
   * the same reason: no property is named by one.
   *
   * Resolved rather than computed, as CSSOM's `getComputedStyle` is: `width`,
   * `height`, `margin-*` and `padding-*` report the used px of the last layout
   * pass when the element has a box. Nothing here flushes — an element that
   * has never been through a flush reports nothing at all.
   */
  function __GetComputedStyleByKey(
    element: unknown,
    key: unknown,
  ): string {
    if (typeof key !== 'string') {
      return '';
    }
    // Name then value, so the value is the second field; an unknown name
    // answers an empty record and falls through to the empty string.
    return splitRecord(getComputedStyleMap(nodeIdOf(element), key, 1))[1] ?? '';
  }

  /**
   * The element's whole computed style as a CSS Typed OM
   * `StylePropertyMapReadOnly`: every author-facing longhand in code-point
   * order, then every custom property it carries, each mapped to a one-element
   * `CSSStyleValue` list.
   *
   * Not a PAPI member — neither reference has one — but the object
   * `Element.computedStyleMap()` answers, reached by name from the realm.
   *
   * A **snapshot**, built per call out of one host answer. The standard's map
   * is `[SameObject]` and live, tracking the element's style as it changes;
   * reproducing that would mean a call per lookup and a lifetime for the map,
   * so this file takes the copy instead. Computed values, not resolved ones:
   * `__GetComputedStyleByKey` is the CSSOM side and this is the Typed OM side,
   * so a `width: 50%` is `50%` here and used px there. Nothing here flushes,
   * so an element that has never been through one answers an empty map — in
   * which every non-custom lookup throws, because to this map no such
   * property exists.
   */
  function __WebCoreWasmComputedStyleMap(
    element: unknown,
  ): ComputedStyleMap {
    const fields = splitRecord(getComputedStyleMap(nodeIdOf(element), '', 0));
    const properties = new Map<string, CSSStyleValue[]>();
    for (let field = 0; field + 1 < fields.length; field += 2) {
      properties.set(fields[field]!, [new CSSStyleValue(fields[field + 1]!)]);
    }
    /**
     * The spec's lookup: ASCII-lowercase the name, and throw a `TypeError` for
     * a name that is not a valid property. Every author-facing longhand is in
     * the map, so absence *is* invalidity — except for a custom property,
     * which is valid whether or not the element carries it and is therefore
     * simply missing.
     */
    const lookup = (name: unknown): CSSStyleValue[] | undefined => {
      const property = String(name).replace(
        /[A-Z]/g,
        (character) => character.toLowerCase(),
      );
      const values = properties.get(property);
      if (values === undefined && !property.startsWith('--')) {
        throw new TypeError(`${property} is not a valid property name`);
      }
      return values;
    };
    const map: ComputedStyleMap = {
      get size() {
        return properties.size;
      },
      get: (name) => lookup(name)?.[0],
      // A fresh list per call, as the standard's sequence is: what the caller
      // does to it is the caller's, not this snapshot's.
      getAll: (name) => [...(lookup(name) ?? [])],
      has: (name) => lookup(name) !== undefined,
      entries: () => properties.entries(),
      keys: () => properties.keys(),
      values: () => properties.values(),
      // WebIDL's maplike order: the value, then the key, then the map.
      forEach: (callback, thisArg) => {
        for (const [name, values] of properties) {
          callback.call(thisArg, values, name, map);
        }
      },
      [Symbol.iterator]: () => properties.entries(),
    };
    return Object.freeze(map);
  }

  /**
   * Marks each element with the css id whose scoped rules it matches: a
   * non-zero id becomes the `l-css-id` attribute, and 0 — or a nullish id,
   * which web-core turns into 0 — removes it, leaving the element to the
   * unscoped rules alone. web-core's `set_css_id`
   * (`web-core/src/main_thread/client/element_apis/style_apis.rs:16-52`); the
   * id is an `i32` there, so it goes through the same `ToInt32` here.
   *
   * `entryName` is ignored. web-core writes it to `l-e-name`, which only its
   * entry-name guard reads; that guard separates a lazy bundle's own
   * `StyleInfo` from its host card's, and here a lazy bundle's `StyleInfo`
   * applies to the whole page, as in native Lynx.
   */
  function __SetCSSId(
    elements: unknown,
    cssId: unknown,
    entryName?: unknown,
  ): undefined {
    void entryName;
    const list = Array.isArray(elements)
      ? elements
      : Array.from(elements as Iterable<unknown>);
    if (list.length === 0) {
      return undefined;
    }
    const id = Number(cssId ?? 0) | 0;
    if (list.length === 1) {
      const nodeId = nodeIdOf(list[0]);
      if (id !== 0) {
        setAttribute(nodeId, 'l-css-id', String(id));
      } else {
        removeAttribute(nodeId, 'l-css-id');
      }
      return undefined;
    }
    setCssIds(packElementIds('setCssIds', list, 0), id);
    return undefined;
  }

  /**
   * A list's element children right now, by node id.
   *
   * web-core reads `element.children`, a *live* `HTMLCollection`, at every
   * step of its two `update-list-info` loops. Here one read is a host call
   * that returns packed `f64` ids, so it is read once rather than at every
   * step, which keeps a batch linear in the list's length. [`updateListInfo`]
   * reads it for its removals alone and does not keep it in step with them:
   * `removeAction`'s positions index the list as the batch found it, and the
   * insertions' positions are the host's to resolve (`createPlaceholders`).
   * [`fillAround`] reads it once per fill and keeps it in step with the cells
   * it builds.
   */
  function listChildren(listNodeId: number): number[] {
    return Array.from(new Float64Array(childElementIds(listNodeId)));
  }

  /**
   * The one live handle for a list child other than a placeholder that has
   * none: a cell `componentAtIndex` answered, or a child a batch removes that
   * [`handlelessPlaceholders`] does not hold.
   *
   * `__GetChildren`'s invariant, in the other place that depends on it: a
   * connected element's handle is held by its parent's, up to the permanent
   * page handle, and such a child is either a cell appended by a
   * `componentAtIndex` the card is still holding or a placeholder whose handle
   * was minted when script was handed it. Undefined therefore means the
   * ownership graph and the tree disagree, and minting a second handle for a
   * node whose first has died would leave the host holding a node no handle
   * names.
   */
  function listChildHandle(nodeId: number, what: string): Handle {
    const handle = handleOf(nodeId);
    if (handle === undefined) {
      throw new Error(
        `__SetAttribute(update-list-info): ${what} ${nodeId}, which no live handle names`,
      );
    }
    return handle;
  }

  /**
   * Has the host create a placeholder for each entry of `chunk`, at the
   * entry's position, files every id it answers as the list's
   * [`handlelessPlaceholders`] (no handle is made for any of them), then
   * writes the chunk's other platform info, and answers how many it created.
   * No card code runs here, so no script sees a placeholder the list holds
   * that is not filed. The host checks every argument before it creates the
   * first placeholder, so a call that throws created none.
   *
   * The host reads the positions as the loop this replaced did, each an index
   * into the list's element children as the placeholders before it left them,
   * so it is handed the batch's positions in their order rather than the
   * children they name.
   */
  function insertPlaceholders(
    listNodeId: number,
    chunk: PlaceholderChunk,
  ): number {
    const ids = new Float64Array(
      createPlaceholders(listNodeId, chunk.positions.buffer, ...chunk.keys),
    );
    let placeholders = handlelessPlaceholders.get(listNodeId);
    if (placeholders === undefined) {
      placeholders = new Set();
      handlelessPlaceholders.set(listNodeId, placeholders);
    }
    for (let at = 0; at < ids.length; at += 1) {
      placeholders.add(ids[at]!);
    }
    const { attributes } = chunk;
    for (let at = 0; at < attributes.length; at += 3) {
      setAttribute(
        ids[attributes[at] as number]!,
        attributes[at + 1] as string,
        attributes[at + 2] as string,
      );
    }
    return ids.length;
  }

  /**
   * Whether `nodeId`, a child of the list `listNodeId`, is one of its
   * placeholders, with a handle or without.
   */
  function isPlaceholder(listNodeId: number, nodeId: number): boolean {
    return handlelessPlaceholders.get(listNodeId)?.has(nodeId) === true
      || handleOf(nodeId)?.[placeholderSymbol] === true;
  }

  /**
   * The handle of a list's placeholder that had none, minted as script is
   * handed it. From here on it is an ordinary handle: filed in the list's child
   * set while it is the list's child, and freed by a collection, as every
   * other handle is, once script and the list both let go of it and no
   * listener registered on it with a `signal` holds it ([`listenersSymbol`]).
   */
  function mintPlaceholder(
    list: Handle,
    listNodeId: number,
    placeholders: Set<number>,
    nodeId: number,
  ): Handle {
    forgetPlaceholder(listNodeId, placeholders, nodeId);
    const placeholder = createHandle(nodeId);
    placeholder[placeholderSymbol] = true;
    adopt(list, placeholder);
    return placeholder;
  }

  /**
   * [`mintPlaceholder`] for a node whose list's handle is not at hand:
   * undefined unless `nodeId` is a placeholder the list `listNodeId` holds
   * with no handle, and also when that list's handle is gone, since the list
   * cannot be connected then and neither can the placeholder. Only that
   * list's set is read: a placeholder without a handle is always its list's
   * child, so a caller that knows the node's parent names the one list that
   * can hold it.
   */
  function placeholderHandle(
    listNodeId: number,
    nodeId: number,
  ): Handle | undefined {
    const placeholders = handlelessPlaceholders.get(listNodeId);
    if (placeholders?.has(nodeId) !== true) {
      return undefined;
    }
    const list = handleOf(listNodeId);
    return list === undefined
      ? undefined
      : mintPlaceholder(list, listNodeId, placeholders, nodeId);
  }

  /**
   * [`placeholderHandle`] under `nodeId`'s parent, which the host is asked
   * for only while some list holds a placeholder without a handle. The host's
   * `parentNode` throws for a number that is no node id at all, and that
   * error goes on: every caller passes an id the host answered.
   */
  function placeholderHandleOf(nodeId: number): Handle | undefined {
    if (handlelessPlaceholders.size === 0) {
      return undefined;
    }
    const listNodeId = parentNode(nodeId);
    return listNodeId === null
      ? undefined
      : placeholderHandle(listNodeId, nodeId);
  }

  /** Takes `nodeId` out of its list's [`handlelessPlaceholders`]. */
  function forgetPlaceholder(
    listNodeId: number,
    placeholders: Set<number>,
    nodeId: number,
  ): undefined {
    placeholders.delete(nodeId);
    if (placeholders.size === 0) {
      handlelessPlaceholders.delete(listNodeId);
    }
    return undefined;
  }

  /**
   * Frees a placeholder no handle names, now that its cell replaced it or a
   * batch removed it: the host detaches and frees it in one call, and owes no
   * collection for it, since nothing in this realm can refer to it.
   */
  function releasePlaceholder(
    listNodeId: number,
    placeholders: Set<number>,
    nodeId: number,
  ): undefined {
    forgetPlaceholder(listNodeId, placeholders, nodeId);
    releaseElement(nodeId);
    return undefined;
  }

  /**
   * Moves a list's placeholder count by `delta`, filing [`buildRevealedCell`]
   * as the list's listener while the count is above zero, so a list whose
   * cells are all built makes the host call this realm for none of its
   * cells' state changes.
   */
  function countPlaceholders(list: Handle, delta: number): undefined {
    const before = list[placeholderCountSymbol] ?? 0;
    const after = before + delta;
    list[placeholderCountSymbol] = after;
    if (before === 0 && after > 0) {
      addListener(list, CONTENT_VISIBILITY_EVENT, buildRevealedCell, undefined);
    } else if (before > 0 && after === 0) {
      removeListener(
        list,
        CONTENT_VISIBILITY_EVENT,
        buildRevealedCell,
        undefined,
      );
    }
    return undefined;
  }

  /**
   * The list's listener for its cells' `contentvisibilityautostatechange`:
   * when a placeholder stops skipping, `componentAtIndex` builds its cell and
   * the cell takes the placeholder's place ([`buildCell`]), and then the run
   * of placeholders after and before it that the relevance region covers is
   * built in the same task ([`fillAround`]).
   *
   * A placeholder stops skipping when a commit finds it inside the relevance
   * region — the encode window, one scrollport past the scrollport each way,
   * stretched toward where a fling or a scroll request is carrying the list —
   * so a cell is built before it scrolls into view, and in the commit after
   * the one that found it, since the event is delivered by a task of its own.
   * The index `componentAtIndex` is asked for is the placeholder's position
   * among the list's children when it is built, which is the cell's index in
   * the card's list as the batches so far have left it.
   *
   * The span [`fillAround`] sizes its run by is read here, on the
   * placeholder's own box, before the cell replaces it: the cell has no box
   * until the next layout, and the placeholder's start and end edges are
   * where the cell's are measured from.
   *
   * A placeholder the event reaches from a nested list is that list's, and
   * one already built — by an earlier event's fill in the same task, which
   * is how most of a commit's reveals end — or moved out of the list is left
   * alone before any host read beyond its parent. A list whose callbacks are
   * cleared keeps its placeholders.
   *
   * The revealed placeholder has a handle, minted for the dispatch that
   * targets it ([`firstHeldIndex`]); the ones [`fillAround`] builds need none.
   */
  function buildRevealedCell(event: DispatchedEvent): undefined {
    if (event.skipped !== false || event.currentTarget === null) {
      return undefined;
    }
    const list = event.currentTarget.elementRefptr as Handle;
    const placeholder = event.target.elementRefptr as Handle;
    const placeholderNodeId = event.target.uid;
    const listNodeId = event.currentTarget.uid;
    if (
      placeholder[placeholderSymbol] !== true
      || parentNode(placeholderNodeId) !== listNodeId
    ) {
      return undefined;
    }
    if (typeof list[listCallbacksSymbol]?.componentAtIndex !== 'function') {
      return undefined;
    }
    const span = scrollRelevanceSpan(listNodeId, placeholderNodeId);
    const index = childIndex(placeholderNodeId);
    const sign = buildCell(list, listNodeId, placeholderNodeId, index);
    if (sign !== undefined) {
      fillAround(list, listNodeId, sign, index, span);
    }
    return undefined;
  }

  /**
   * Builds the cell for the placeholder at `index` of `list`'s children and
   * puts it in the placeholder's place, answering the cell's sign, or
   * undefined when the list has no `componentAtIndex` or it answered no
   * number, in which case the placeholder stays. When `componentAtIndex`
   * answers no number, or throws, the list is marked
   * [`LIST_UNANSWERED_ATTRIBUTE`] ([`markUnanswered`]) before this returns or
   * the exception goes on, so none of its placeholders is held at its
   * estimate any longer.
   *
   * `componentAtIndex` appends a cell it builds (ReactLynx's `list.ts:202`)
   * and answers a reused one detached. A placeholder with a handle is replaced
   * by it (`replaceElement`) and disowned, so once script lets go nothing holds
   * it but a listener registered on it with a `signal`, which keeps it
   * reachable from that signal until the listener is removed or the signal
   * aborts ([`listenersSymbol`]). One with none — the run [`fillAround`]
   * builds, unless script was handed it meanwhile, `componentAtIndex`
   * included — has the cell inserted before it and is freed at once
   * ([`releasePlaceholder`]). Either way the list's children keep their
   * positions, with the cell where the placeholder was, so a caller holding
   * the list's children ([`listChildren`]) keeps them in step by writing the
   * sign at `index`.
   */
  function buildCell(
    list: Handle,
    listNodeId: number,
    placeholderNodeId: number,
    index: number,
  ): number | undefined {
    const componentAtIndex = list[listCallbacksSymbol]
      ?.componentAtIndex as ListCallback;
    if (typeof componentAtIndex !== 'function') {
      return undefined;
    }
    let sign: unknown;
    try {
      sign = componentAtIndex(
        list,
        listNodeId,
        index,
        // The operation id, which no readback here consumes, and
        // `enableReuseNotification`, which needs the recycling pool this engine
        // does not have. web-core passes the same two constants.
        0,
        false,
      );
    } catch (error) {
      markUnanswered(list, listNodeId);
      throw error;
    }
    if (typeof sign !== 'number') {
      markUnanswered(list, listNodeId);
      return undefined;
    }
    const cell = listChildHandle(sign, 'componentAtIndex answered');
    const placeholders = handlelessPlaceholders.get(listNodeId);
    if (placeholders?.has(placeholderNodeId) === true) {
      insertBefore(listNodeId, sign, placeholderNodeId);
      adopt(list, cell);
      releasePlaceholder(listNodeId, placeholders, placeholderNodeId);
    } else {
      const placeholder = handleOf(placeholderNodeId);
      replaceElement(sign, placeholderNodeId);
      adopt(list, cell);
      if (placeholder !== undefined) {
        disown(placeholder);
        placeholder[placeholderSymbol] = undefined;
      }
    }
    removeAttribute(sign, LIST_PLACEHOLDER_ATTRIBUTE);
    cell[placeholderSymbol] = undefined;
    countPlaceholders(list, -1);
    return sign;
  }

  /**
   * Writes [`LIST_UNANSWERED_ATTRIBUTE`] onto the list the first time it is
   * called for it; later calls cross nothing, so a `componentAtIndex` that
   * answers no number for every item restyles the list's children once.
   */
  function markUnanswered(list: Handle, listNodeId: number): undefined {
    if (list[unansweredSymbol] !== true) {
      setAttribute(listNodeId, LIST_UNANSWERED_ATTRIBUTE, '');
      list[unansweredSymbol] = true;
    }
    return undefined;
  }

  /**
   * The list's preload: after the cell at `index` was built for a revealed
   * placeholder, builds the placeholders after and before it whose count, at
   * the size of a built sibling, covers the relevance region.
   *
   * Without it a commit reveals only the few placeholders the region holds
   * at their estimate — a cell without `estimated-main-axis-size-px` stands
   * at a whole scrollport (`100cqh`) — and each built cell's real size is
   * known only a commit later, so one commit and one delivery build about a
   * dozen cells. A list of short cells scrolled faster than that, a fling
   * over a long feed, shows the list's background between the built cells
   * and the scrollport's edge until the scroll slows. Building the run here
   * fills the region in one delivery instead.
   *
   * The geometry is the engine's: `span` is `scrollRelevanceSpan`'s answer for
   * the placeholder, read before it was replaced — how far the region the next
   * commit decides relevance against reaches past the placeholder's start
   * (`ahead`) and before its end (`behind`) on the list's axis, a fling's or a
   * request's reach included. The count is this protocol's: the run is
   * `ceil((ahead - size) / size)` children after the cell and
   * `ceil((behind - size) / size)` before it, `size` being the border-box
   * extent on the axis of the nearest built sibling with a box, looked for
   * first before the cell, then after it, [`FILL_REFERENCE_REACH`] children
   * each way. Every child of the run counts, built or not, and only its
   * placeholders are built, each by its own index; a `componentAtIndex` that
   * answers no number ends the run on that side. With no measured sibling —
   * the list's first delivery — the cell is built alone, and the next
   * delivery has one. The size is at least 1px, so a degenerate measurement
   * cannot make the run longer than the span is in px.
   *
   * A cell this builds past the region carries no estimate under
   * `l-lazy-cells`, so it skips and stands at 0 until the region reaches it;
   * one inside it is laid out at its own size in the next commit. A run sized
   * from a sibling of a different height under- or overshoots, and the next
   * reveal corrects it from the cells then laid out.
   *
   * web-core has no such step, because it builds every cell inside the batch.
   * Native's list lays cells out from an anchor until its visible area is
   * filled, measuring each, and then builds `preload-buffer-count` more on the
   * side it is moving to (`GetTargetIndexForPreloadBuffer` in
   * `lynx/core/list/decoupled_linear_layout_manager.cc`); here the cells'
   * sizes are known only after a commit, so the count comes from a sibling
   * measured in the last one.
   */
  function fillAround(
    list: Handle,
    listNodeId: number,
    sign: number,
    index: number,
    span: string,
  ): undefined {
    if (span === '') {
      return undefined;
    }
    const fields = splitRecord(span);
    const horizontal =
      getAttribute(listNodeId, 'scroll-orientation') === 'horizontal';
    const ahead = Number(fields[horizontal ? 0 : 2]);
    const behind = Number(fields[horizontal ? 1 : 3]);
    const children = listChildren(listNodeId);
    const at = children[index] === sign ? index : children.indexOf(sign);
    if (at < 0) {
      return undefined;
    }
    const size = referenceSize(listNodeId, children, at, horizontal);
    if (size === undefined) {
      return undefined;
    }
    fillRun(list, listNodeId, children, at, 1, runLength(ahead, size));
    fillRun(list, listNodeId, children, at, -1, runLength(behind, size));
    return undefined;
  }

  /**
   * The extent on the list's axis of the built child nearest `index`, looked
   * for before it and then after it, or undefined when none within
   * [`FILL_REFERENCE_REACH`] has a box with a positive extent in the last
   * layout. A placeholder is no reference: it stands at its estimate, not at
   * a cell's size.
   */
  function referenceSize(
    listNodeId: number,
    children: number[],
    index: number,
    horizontal: boolean,
  ): number | undefined {
    for (const step of [-1, 1]) {
      for (let distance = 1; distance <= FILL_REFERENCE_REACH; distance += 1) {
        const nodeId = children[index + step * distance];
        if (nodeId === undefined) {
          break;
        }
        if (isPlaceholder(listNodeId, nodeId)) {
          continue;
        }
        const size = laidOutExtent(nodeId, horizontal);
        if (size !== undefined) {
          return Math.max(size, 1);
        }
      }
    }
    return undefined;
  }

  /**
   * A child's border-box width or height in the last layout, from the base
   * set's `boundingClientRect` (status code, `left`, `top`, `width`,
   * `height`), or undefined for one with no box, which answers zeros.
   */
  function laidOutExtent(
    nodeId: number,
    horizontal: boolean,
  ): number | undefined {
    const answer = callElementMethod(nodeId, 'boundingClientRect', '');
    if (typeof answer !== 'string') {
      return undefined;
    }
    const fields = splitRecord(answer);
    if (fields[0] !== '0') {
      return undefined;
    }
    const size = Number(fields[horizontal ? 3 : 4]);
    return Number.isFinite(size) && size > 0 ? size : undefined;
  }

  /**
   * Builds the placeholders among the `count` children after (`step` 1) or
   * before (`step` -1) the one at `index`, keeping `children` in step.
   */
  function fillRun(
    list: Handle,
    listNodeId: number,
    children: number[],
    index: number,
    step: 1 | -1,
    count: number,
  ): undefined {
    let remaining = count;
    for (
      let at = index + step;
      remaining > 0 && at >= 0 && at < children.length;
      at += step
    ) {
      remaining -= 1;
      const nodeId = children[at]!;
      if (!isPlaceholder(listNodeId, nodeId)) {
        continue;
      }
      const sign = buildCell(list, listNodeId, nodeId, at);
      if (sign === undefined) {
        return undefined;
      }
      children[at] = sign;
    }
    return undefined;
  }

  /**
   * `__SetAttribute(list, "update-list-info", operations)` — the list data
   * protocol, which is how a compiled ReactLynx `<list>` gets its cells.
   *
   * The card never builds a list's children itself. It records a batch of
   * insertions and removals against *indices*, writes the batch here, and
   * files a fresh `componentAtIndex`/`enqueueComponent` pair immediately
   * afterwards (`ListUpdateInfoRecording.flush`, ReactLynx's
   * `snapshot/list/listUpdateInfo.ts`). This member replays the batch: each
   * insertion is a placeholder `list-item` at its index, carrying the entry's
   * platform info ([`insertPlaceholders`]), and each removal hands a built cell
   * to `enqueueComponent` and removes it, or frees a placeholder no handle
   * names ([`releasePlaceholder`]). A placeholder becomes its cell
   * only when it, or a placeholder near it, stops skipping
   * ([`buildRevealedCell`], [`fillAround`]), so `componentAtIndex` runs for
   * the cells a scroll reaches, as native's list calls it for the cells its
   * layout and preload reach, and not for every cell up front.
   *
   * web-core's `client/mainthread/elementAPIs/createElementAPI.ts:505-552`
   * builds every cell inside the batch instead, so its list's children are
   * all built cells. Here a list's children are cells and placeholders, in
   * the card's order; a placeholder is a plain `list-item` with no content,
   * so `__GetChildren` answers it and a query by a cell's own id or class
   * does not find a cell not yet built.
   *
   * **It runs in a microtask, and that is load-bearing.** `flush()` writes the
   * operations *before* it files the callbacks, so a batch serviced
   * synchronously would run against the previous render's pair — or, for a
   * list's first batch, against no pair at all. Deferring to the end of the
   * current task is what makes the two calls one operation. The payload is
   * still read synchronously, as web-core's destructuring is; only the
   * callbacks are read late.
   *
   * `queueMicrotask` is a WHATWG global the built-ins do not count on: no module
   * installs one in the MTS realm (the BTS runtime's own `lynx.queueMicrotask` is
   * written over `Promise.resolve().then`), so that is what this uses. The
   * scheduling is the same — a promise job is a microtask — and the checkpoint
   * ending the entry drains it. The one difference is where a throw lands: a
   * `queueMicrotask` callback throws to the global error handler, a promise
   * job leaves an unhandled rejection, which the realm reports through the
   * runtime's rejection tracker.
   *
   * Deliberate deviations from web-core besides the placeholders:
   *
   * - A `null` or non-object payload is a no-op. web-core destructures the
   *   value at the call and so throws a `TypeError` naming neither the list
   *   nor the member; nothing a card does reaches that, and failing a whole
   *   render for it buys nothing.
   * - A sign `componentAtIndex` answers that no live handle names is a throw.
   *   web-core skips it (`if (childElement)`), because its handle index is a
   *   `WeakRef` table it treats as best-effort. Here it is the ownership graph
   *   and the tree disagreeing about an element this very call just built.
   * - A batch serviced while the list has no `componentAtIndex` inserts
   *   nothing, as web-core's `componentAtIndex?.(…)` builds nothing.
   *
   * `updateAction` is ignored: web-core's accepted payload type has only
   * `insertAction` and `removeAction`, and what an update carries is the
   * platform info of a cell that stayed where it was.
   *
   * The list's children are read once per batch with removals
   * ([`listChildren`]) rather than at every step, which keeps a batch linear
   * in the list's length. `removeAction` holds ascending indices into
   * the pre-removal list, so the i-th removal's `position - i` in the list as
   * it then stands is `position` in the list the batch started with. The
   * insertions' positions are the host's to resolve, against the children the
   * removals left.
   *
   * Both arrays are the card's, so reading them, or converting what they hold,
   * can run card code. All of it is read before the batch changes the tree
   * ([`readPlaceholders`]): a throw there changes nothing. Afterwards card code
   * runs only in `enqueueComponent`, between two removals, and the placeholder
   * count takes what the batch released and created before any throw.
   */
  function updateListInfo(list: unknown, operations: unknown): undefined {
    const handle = list as Handle;
    const listNodeId = nodeIdOf(handle);
    if (typeof operations !== 'object' || operations === null) {
      return undefined;
    }
    const { insertAction, removeAction } = operations as {
      insertAction?: unknown;
      removeAction?: unknown;
    };
    void Promise.resolve().then(() => {
      const callbacks = handle[listCallbacksSymbol];
      const componentAtIndex = callbacks?.componentAtIndex as ListCallback;
      const enqueueComponent = callbacks?.enqueueComponent as ListCallback;
      const removals: unknown[] = Array.isArray(removeAction)
        ? removeAction
        : [];
      const insertions: unknown[] =
        Array.isArray(insertAction) && typeof componentAtIndex === 'function'
          ? insertAction
          : [];
      if (removals.length === 0 && insertions.length === 0) {
        return;
      }
      const positions = Float64Array.from(removals, Number);
      const chunks = readPlaceholders(insertions);
      let placeholders = 0;
      try {
        if (positions.length > 0) {
          const children = listChildren(listNodeId);
          const removed = new Set<number>();
          for (let at = 0; at < positions.length; at += 1) {
            const childNodeId = children[positions[at]!];
            if (childNodeId === undefined || removed.has(childNodeId)) {
              continue;
            }
            removed.add(childNodeId);
            // A placeholder is no cell the card built, so it has nothing to
            // enqueue; one no handle names is freed here and now.
            const handleless = handlelessPlaceholders.get(listNodeId);
            if (handleless?.has(childNodeId) === true) {
              releasePlaceholder(listNodeId, handleless, childNodeId);
              placeholders -= 1;
              continue;
            }
            const child = listChildHandle(childNodeId, 'the list holds child');
            if (child[placeholderSymbol] === true) {
              child[placeholderSymbol] = undefined;
              placeholders -= 1;
            } else {
              enqueueComponent?.(handle, listNodeId, childNodeId);
            }
            removeElement(childNodeId);
            disown(child);
          }
        }
        if (chunks.length > 0) {
          if (handle[lazyCellsSymbol] !== true) {
            setAttribute(listNodeId, LAZY_CELLS_ATTRIBUTE, '');
            handle[lazyCellsSymbol] = true;
          }
          for (const chunk of chunks) {
            placeholders += insertPlaceholders(listNodeId, chunk);
          }
        }
      } finally {
        countPlaceholders(handle, placeholders);
      }
    });
    return undefined;
  }

  /**
   * `null`/`undefined` removes; anything else is stringified, which is what
   * web-core's `setElementPropertyOrAttribute` does for every name that is not
   * a live property of its HTML stand-in element. `id`, `class`, and `style`
   * reach their specialized DOM paths inside the native `setAttribute` member.
   * A separate typed copy serves the Lynx fields() API. Functions remain local;
   * cross-thread readback uses the structured clone of `postMessage`.
   *
   * The exception is a value that is not a string, number or boolean under one
   * of the [`STRUCTURED_PROPERTIES`] of the element's tag —
   * `markdown-style={{link: {color: 'ff0000'}}}` on an `x-markdown` — which is
   * written as its JSON text, to the attribute that property reflects to, as
   * web-core's property setter writes it: `String(JSON.stringify(value))`, so a
   * value JSON has no text for is `"undefined"` and one it refuses (a cycle, a
   * BigInt) throws, as there.
   *
   * `update-list-info` is the one name that is not an attribute at all: it is
   * the list data protocol's one command, and it goes to [`updateListInfo`]
   * instead of being stringified onto the element.
   *
   * `src` on a `frame` is an attribute like any other, and then also a load:
   * once the attribute is written, `frame.ts` is told the new value (`null`
   * for a removal) and replaces whatever card the frame showed. So are a
   * frame's `data` and `global-props`, as the text the attribute now holds —
   * an object's JSON text, any other value as its string, `null` for a
   * removal — which the frame's card boots with, or takes as an update once
   * it booted, when it is the text of a plain object.
   */
  function __SetAttribute(
    element: unknown,
    name: unknown,
    value: unknown,
  ): undefined {
    if (name === 'update-list-info') {
      return updateListInfo(element, value);
    }
    const nodeId = nodeIdOf(element);
    let key = String(name);
    // The text the attribute now holds, or `null` once it is removed.
    let written: string | null = null;
    if (value === null || value === undefined) {
      removeAttribute(nodeId, key);
      (element as Handle)[attributeValuesSymbol]?.delete(key);
    } else {
      let text: string | undefined;
      if (
        typeof value !== 'string' && typeof value !== 'number'
        && typeof value !== 'boolean'
        && STRUCTURED_PROPERTY_NAMES.has(key)
      ) {
        const attribute = STRUCTURED_PROPERTIES.get(tagName(nodeId))?.get(key);
        if (attribute !== undefined) {
          key = attribute;
          text = String(JSON.stringify(value));
        }
      }
      written = text ?? String(value);
      setAttribute(nodeId, key, written);
      if (typeof value === 'string' && !keepsAttributeString(key)) {
        (element as Handle)[attributeValuesSymbol]?.delete(key);
      } else {
        valuesOf(element, attributeValuesSymbol).set(
          key,
          copyElementValue(value),
        );
      }
    }
    if (key === 'id') {
      (element as Handle)[idSymbol] = written;
    } else if (key.startsWith('data-') && !/[A-Z]/.test(key)) {
      const handle = element as Handle;
      handle[datasetVersionSymbol] = (handle[datasetVersionSymbol] ?? 0) + 1;
    }
    if (key === EXPOSURE_ID) {
      syncExposureListener(element as Handle);
    }
    if ((element as Handle)[frameSymbol] === true) {
      if (key === 'src') {
        frames.frameSourceChanged(element as object, nodeId, written);
      } else if (key === 'data' || key === 'global-props') {
        frames.frameDataChanged(element as object, key, written);
      }
    }
    return undefined;
  }

  /**
   * Runs one UI method on one element and shapes its answer.
   *
   * The host asks the element's kind for the method by name, then the base set
   * every element has, and answers a status code, or a record of fields for a
   * method with data. The status codes are the table every `invoke` path
   * reports:
   *
   * | Code | Name | Meaning |
   * | --- | --- | --- |
   * | 0 | `SUCCESS` | The method ran. |
   * | 3 | `METHOD_NOT_FOUND` | Neither the element's kind nor the base set has a method of that name; web-core's code rather than native's generic 1. |
   * | 4 | `PARAM_INVALID` | The method refused its params. |
   * | 7 | `INVALID_STATE_ERROR` | The element is not in a state the method can run in, such as `show` on a modal `dialog`; native's code (web-core answers 4). |
   * | 8 | `OPERATION_ERROR` | The method ran and its operation failed; native's code. |
   *
   * A method with nothing to report answers a bare code and no `data`. A
   * method with data answers a record (`record.ts`) whose first field is
   * the code and whose remaining fields are the method's own, which
   * `decodeMethodData` turns into its `data`.
   *
   * `params` crosses as JSON text. A value JSON cannot carry — a cycle, a
   * BigInt — crosses as `null`, which a method that requires params refuses.
   * `boundingClientRect` reads none and is the frequent call, so it sends the
   * empty string without serializing anything.
   *
   * The host may answer a promise of the finished result, which is returned
   * as it is: its `data` is already the object the caller receives.
   */
  function invokeUIMethod(
    handle: Handle,
    method: string,
    params: unknown,
  ): InvokeResult | Promise<InvokeResult> {
    if (method === TRANSFER_CONTROL && tagName(nodeIdOf(handle)) === 'canvas') {
      return transferControlToOffscreen(handle);
    }
    let text = '';
    if (method !== 'boundingClientRect') {
      try {
        text = JSON.stringify(params ?? {}) ?? 'null';
      } catch {
        text = 'null';
      }
    }
    const answer = callElementMethod(nodeIdOf(handle), method, text);
    if (answer instanceof Promise) return answer;
    if (typeof answer === 'number') {
      return { code: answer, data: undefined };
    }
    const fields = splitRecord(answer);
    return {
      code: Number(fields[0]),
      data: decodeMethodData(handle, method, fields.slice(1)),
    };
  }

  /**
   * HTML's `transferControlToOffscreen()` on a `canvas`, answered as a
   * hand-over token rather than an object: `canvasTransferControl` makes a
   * canvas entry bound to the element as its placeholder, `canvasDetach` takes
   * it out of this realm's table at once, and `data` is `{token, width,
   * height}` — the token `canvasAttach` takes in any realm of the view, and the
   * placeholder's `width` and `height` at the transfer. The data is three
   * numbers, so the background thread's `invoke` reply carries it as it is.
   * A token nobody attaches stays in the view's hand-over store until the view
   * ends.
   *
   * A canvas whose control was already transferred answers 7,
   * `INVALID_STATE_ERROR`, the code the host answers a kind's method failing
   * with `InvalidStateError` (web-core answers 4 for any method that throws).
   * An element of another kind takes the generic path, which answers 3.
   */
  function transferControlToOffscreen(handle: Handle): InvokeResult {
    const entry = canvasTransferControl(nodeIdOf(handle));
    if (typeof entry === 'string') return { code: 7, data: undefined };
    const [id, width, height] = new Float64Array(entry) as unknown as [
      number,
      number,
      number,
    ];
    return { code: 0, data: { token: canvasDetach(id), width, height } };
  }

  /**
   * The `data` of a UI method that answered a record, from the fields the
   * method wrote after the status code.
   *
   * The host passes those fields through unread, so the object a caller receives is built here, one arm
   * per method name, each field a number in CSS px:
   *
   * - `boundingClientRect`, the base set's:
   *   `{id, dataset, left, top, right, bottom, width, height}`. The host sends
   *   `left`, `top`, `width`, `height`; `right` and `bottom` are derived here
   *   rather than sent, because they are sums. `id` and `dataset` ride along
   *   as native iOS does (`LynxUI.m:1491`; web-core reports the id only):
   *   `id` is the attribute, empty when the element carries none, the way
   *   `element.id` is, and `dataset` is the copy `__GetDataset` hands out, so
   *   what the caller receives is the caller's own. The rect is the last
   *   completed layout pass's, in viewport CSS px with ancestor scroll offsets
   *   applied and transforms ignored — native's own conversion has no
   *   transform support either. Nothing here flushes: a job that mutates and
   *   measures sees the pre-mutation geometry until it calls
   *   `__FlushElementTree`, which is also the order ReactLynx's
   *   `Element.invoke` uses.
   * - `scrollBy`, a `scroll-view`'s and a `list`'s: `{consumedX, consumedY,
   *   unconsumedX, unconsumedY}`, what the scrolling axis moved and what
   *   neither axis did. The base set's `scrollBy` answers no data.
   * - `getScrollInfo`, a `scroll-view`'s: `{scrollX, scrollY, scrollRange,
   *   maxScrollOffset}`, the offset and the scrolling axis's maximum offset,
   *   under both names.
   * - `getScrollContainerInfo`, a `list`'s: `{scrollTop, scrollLeft,
   *   scrollHeight, scrollWidth}`, web-core's names and order.
   * - `getVisibleCells`, a `list`'s: an array of `{id, itemKey, index, left,
   *   top, right, bottom}`, one per cell in the scrollport, in child order.
   *   The host writes the cell count first and then seven fields per cell in
   *   that order; `id` and `itemKey` are strings (empty when the cell carries
   *   no such attribute), the rest numbers, the rect relative to the list's
   *   scrollport rather than web-core's viewport.
   * - `getTextBoundingRect`, a `text`'s: `{boundingRect, boxes}`, each rect
   *   `{left, top, right, bottom, width, height}` in viewport CSS px, the
   *   space `boundingClientRect` answers in. The host writes the box count
   *   and then `left`, `top`, `width`, `height` per box, one box per line the
   *   range shows content on; `boundingRect` is their union, built here as
   *   iOS's `CGRectUnion` builds it (`LynxUIText.m:867-887`), so one box is
   *   its own union. No `id` or `dataset` rides along: the natives send only
   *   the two keys. A `markdown`'s answers in the same record and shape, its
   *   offsets the rendered text's.
   * - `setTextSelection`, a `text`'s: `getTextBoundingRect`'s `{boundingRect,
   *   boxes}` over the range it selected, plus `handles`, two `{x, y,
   *   radius}` in viewport CSS px: the start handle at the first box's
   *   bottom-left, the end handle at the last box's bottom-right. The host
   *   writes the boxes as `getTextBoundingRect` does and then the six handle
   *   numbers. A call that cleared the selection (a negative coordinate)
   *   answers a bare code and no `data`.
   * - `getSelectedText`, a `text`'s: `{selectedText}`, one string field,
   *   `""` when nothing in the element is selected.
   * - `getContent`, a `markdown`'s: `{content}`, one string field.
   * - `getImages`, a `markdown`'s: `{images}`, the typings' shape (web-core
   *   answers the bare array). The host writes the count and then each URL.
   * - `getParseResult`, a `markdown`'s: `{id, result}`, the typings' and
   *   native's shape (web-core answers the bare map), `result` an object from
   *   each tag name asked to its `{start, end}` ranges. The host writes `id`,
   *   the tag count, and per tag its name, its range count and two numbers
   *   per range.
   * - `getCharIndexByPoint`, a `markdown`'s: `{index}`.
   * - `getValue`, an `x-input`'s and an `x-textarea`'s: `{value,
   *   selectionStart, selectionEnd, isComposing}`, the typings' members, plus
   *   `selectionBegin`, web-core's name for the start (`XInput.ts`), so a
   *   card written against either reads it. The host writes the value, the
   *   two UTF-16 offsets and `1` or `0` for composing.
   * - `startAnimate`, `pauseAnimation`, `resumeAnimation` and
   *   `stopAnimation`, an `image`'s: native's message as a bare string
   *   (`"Animation restarted."`, `"Animation paused."`, `"Animation
   *   resumed."`, `"Animation stopped."`), whether or not anything plays.
   * - `play` and `pause`, a `video`'s: `{success: true}`, what Android and iOS
   *   both answer a call that succeeded with. The host writes one field, `1`.
   *
   * A method without an arm gets the fields themselves.
   */
  function decodeMethodData(
    handle: Handle,
    method: string,
    fields: string[],
  ): unknown {
    switch (method) {
      case 'boundingClientRect': {
        const [left = 0, top = 0, width = 0, height = 0] = fields.map(Number);
        return {
          id: __GetID(handle) ?? '',
          dataset: __GetDataset(handle),
          left,
          top,
          right: left + width,
          bottom: top + height,
          width,
          height,
        };
      }
      case 'scrollBy': {
        const [consumedX, consumedY, unconsumedX, unconsumedY] = fields.map(
          Number,
        );
        return { consumedX, consumedY, unconsumedX, unconsumedY };
      }
      case 'getScrollInfo': {
        const [scrollX, scrollY, scrollRange, maxScrollOffset] = fields.map(
          Number,
        );
        return { scrollX, scrollY, scrollRange, maxScrollOffset };
      }
      case 'getScrollContainerInfo': {
        const [scrollTop, scrollLeft, scrollHeight, scrollWidth] = fields.map(
          Number,
        );
        return { scrollTop, scrollLeft, scrollHeight, scrollWidth };
      }
      case 'getVisibleCells': {
        const count = Number(fields[0] ?? 0);
        const cells = [];
        for (let cell = 0; cell < count; cell++) {
          const [id = '', itemKey = '', ...numbers] = fields.slice(
            1 + cell * 7,
            8 + cell * 7,
          );
          const [index, left, top, right, bottom] = numbers.map(Number);
          cells.push({ id, itemKey, index, left, top, right, bottom });
        }
        return cells;
      }
      case 'getTextBoundingRect': {
        const { boundingRect, boxes } = textBoxes(fields);
        return { boundingRect, boxes };
      }
      case 'setTextSelection': {
        const { boundingRect, boxes, rest } = textBoxes(fields);
        const handles = [0, 1].map((handle) => {
          const [x = 0, y = 0, radius = 0] = rest.slice(
            handle * 3,
            handle * 3 + 3,
          ).map(Number);
          return { x, y, radius };
        });
        return { boundingRect, boxes, handles };
      }
      case 'getSelectedText':
        return { selectedText: fields[0] ?? '' };
      case 'getContent':
        return { content: fields[0] ?? '' };
      case 'getImages': {
        const count = Number(fields[0] ?? 0);
        return { images: fields.slice(1, 1 + count) };
      }
      case 'getParseResult': {
        const id = fields[0] ?? '';
        const count = Number(fields[1] ?? 0);
        const result: Record<string, { start: number; end: number }[]> = {};
        let at = 2;
        for (let tag = 0; tag < count; tag++) {
          const name = fields[at] ?? '';
          const ranges = Number(fields[at + 1] ?? 0);
          const list = [];
          for (let range = 0; range < ranges; range++) {
            const start = Number(fields[at + 2 + range * 2]);
            const end = Number(fields[at + 3 + range * 2]);
            list.push({ start, end });
          }
          result[name] = list;
          at += 2 + ranges * 2;
        }
        return { id, result };
      }
      case 'getCharIndexByPoint':
        return { index: Number(fields[0]) };
      case 'startAnimate':
      case 'pauseAnimation':
      case 'resumeAnimation':
      case 'stopAnimation':
        return fields[0] ?? '';
      case 'play':
      case 'pause':
        return { success: fields[0] === '1' };
      case 'getValue': {
        const [value = '', start = '0', end = '0', composing = '0'] = fields;
        const selectionStart = Number(start);
        return {
          value,
          selectionStart,
          selectionEnd: Number(end),
          isComposing: composing === '1',
          selectionBegin: selectionStart,
        };
      }
      default:
        return fields;
    }
  }

  /**
   * The MTS UI-method call. `params` goes to the method as JSON text; see
   * `invokeUIMethod`. `boundingClientRect` reads none of it: the options it
   * takes on the platforms — `relativeTo`, `androidEnableTransformProps`,
   * `iOSEnableAnimationProps` — each name behavior this engine does not have.
   *
   * The callback runs synchronously inside the call, exactly once, as
   * web-core's does: the answer is already in hand when the host returns, and
   * a card that measures and then acts in the same job depends on it. A
   * `selectTab`, a `scrollTo` or a `scrollIntoView` answers as soon as the
   * scroll is requested, not when a smooth one ends, as web-core's does.
   * Where the host answers a promise, the callback runs, exactly once, when
   * that settles.
   */
  function __InvokeUIMethod(
    element: unknown,
    method: unknown,
    params: unknown,
    callback: (result: InvokeResult) => void,
  ): undefined {
    whenSettled(callback)(
      invokeUIMethod(element as Handle, String(method), params),
    );
    return undefined;
  }

  /**
   * The animations `__ElementAnimate` started, by the name it was given. It
   * holds the host's animation id, never a handle, so it keeps no element
   * alive.
   */
  const mainThreadAnimations = new Map<unknown, number>();

  /**
   * The one main-thread element animation operation, which `__ElementAnimate`
   * runs over its table: web-core's `__ElementAnimate` (`createElementAPI.ts`). START cancels the
   * animation the name already files and starts a new one,
   * `Element.animate(keyframes, options)` on the document timeline; PLAY,
   * PAUSE, CANCEL and FINISH act on the one the name files, and CANCEL and
   * FINISH let go of the name, after which the host is told the id is no
   * longer held. A natural finish keeps the name, so a PLAY runs the
   * animation again. A name that files nothing does nothing.
   *
   * It throws what the standard throws: the `TypeError` of keyframes or
   * timing `Element.animate()` refuses, and the `InvalidStateError` of
   * finishing an animation that repeats forever. Nothing here waits or
   * flushes; the animation starts at the next style flush.
   */
  function elementAnimate(
    animations: Map<unknown, number>,
    element: unknown,
    operation: unknown,
    name: unknown,
    keyframes: unknown,
    options: unknown,
  ): undefined {
    const current = animations.get(name);
    switch (operation) {
      case ANIMATION_START: {
        if (current !== undefined) cancelAnimation(current);
        animations.delete(name);
        const answer = animateElement(
          nodeIdOf(element),
          ...effectTimingArguments(options),
          ...keyframeArguments(keyframes),
        );
        if (typeof answer === 'string') throw new TypeError(answer);
        animations.set(name, answer);
        break;
      }
      case ANIMATION_PLAY:
        if (current !== undefined) playAnimation(current);
        break;
      case ANIMATION_PAUSE:
        if (current !== undefined) pauseAnimation(current);
        break;
      case ANIMATION_CANCEL:
        if (current !== undefined) cancelAnimation(current);
        animations.delete(name);
        break;
      case ANIMATION_FINISH: {
        if (current === undefined) break;
        const refusal = finishAnimation(current);
        if (refusal !== undefined) throw domError('InvalidStateError', refusal);
        releaseAnimation(current);
        animations.delete(name);
        break;
      }
    }
    return undefined;
  }

  /**
   * The main-thread element animation PAPI, as ReactLynx's worklet
   * `Animation` calls it: `args` is `[operation, name, keyframes?, options?]`,
   * `options` in web-core's main-thread vocabulary (`mapTimingOptions`).
   */
  function __ElementAnimate(element: unknown, args: unknown): undefined {
    const [operation, name, keyframes, options] = args as unknown[];
    return elementAnimate(
      mainThreadAnimations,
      element,
      operation,
      name,
      keyframes,
      mapTimingOptions(options),
    );
  }

  /**
   * Takes one node out of a name's global-bind registry, dropping the name's
   * entry with its last member so the registry holds only names something is
   * registered for.
   */
  function forgetGlobalNode(name: string, nodeId: number): undefined {
    const nodes = globalNodes.get(name);
    if (nodes === undefined) {
      return undefined;
    }
    nodes.delete(nodeId);
    if (nodes.size === 0) {
      globalNodes.delete(name);
    }
    return undefined;
  }

  const dispatchStack: (OpenDispatch | undefined)[] = [];
  let listenerOpenEpoch = 0;

  function hasActiveDispatchFor(name: string): boolean {
    for (let i = 0; i < dispatchStack.length; i += 1) {
      if (dispatchStack[i]?.name === name) {
        return true;
      }
    }
    return false;
  }

  function reconcile(handle: Handle, name: string): undefined {
    const told = handle[kindsSymbol];
    const prevKinds = told?.get(name) ?? 0;
    const kinds = kindsOf(handle, name);
    if (kinds !== prevKinds) {
      if (kinds === 0) {
        told?.delete(name);
        listenerClosed(nodeIdOf(handle), name);
      } else {
        (handle[kindsSymbol] ??= new Map()).set(name, kinds);
        listenerOpened(nodeIdOf(handle), name, kinds);
        if (
          (kinds & ~prevKinds & (KIND_BUBBLE | KIND_CAPTURE | KIND_GLOBAL))
            !== 0
          && hasActiveDispatchFor(name)
        ) {
          listenerOpenEpoch = (listenerOpenEpoch + 1) | 0;
        }
      }
    }
    if ((kinds & KIND_GLOBAL) !== 0) {
      let nodes = globalNodes.get(name);
      if (nodes === undefined) {
        nodes = new Set();
        globalNodes.set(name, nodes);
      }
      // Re-adding a member a `Set` already holds leaves it where it was, which
      // is what keeps a re-filed handler in its original delivery position.
      nodes.add(nodeIdOf(handle));
    } else {
      forgetGlobalNode(name, nodeIdOf(handle));
    }
    if (name === APPEAR_EVENT || name === DISAPPEAR_EVENT) {
      syncExposureListener(handle);
    }
    return undefined;
  }

  /**
   * `addEventListener`, with the standard's registration identity:
   * (element, name, callback, capture). A second add of the same four is
   * ignored outright — including its options, so re-adding with `once` neither
   * files a second listener nor changes the first.
   *
   * A list going from empty to occupied can be what opens this event name
   * with the host, which is what makes the view listen for the event at
   * all. The telling goes through [`reconcile`], because an `__AddEvent`
   * handler counts under the same name and neither kind may close it while the
   * other still wants it.
   */
  function addListener(
    handle: Handle,
    eventName: unknown,
    callback: unknown,
    options: unknown,
  ): undefined {
    if (typeof callback !== 'function') {
      // web-core ignores a non-callable under the default closure type; a
      // string handler is a background-thread name, supported by __AddEvent.
      return undefined;
    }
    const signal = signalOption(options);
    if (signal?.reason !== undefined) {
      return undefined;
    }
    const name = String(eventName).toLowerCase();
    const settings = (options ?? undefined) as
      | Record<string, unknown>
      | undefined;
    const phase = settings?.['capture'] ? CAPTURE : BUBBLE;
    const list = listsFor(handle, name)[phase];
    if (list.some((registration) => registration.callback === callback)) {
      return undefined;
    }
    const registration: Registration = {
      callback,
      once: Boolean(settings?.['once']),
      removed: false,
    };
    list.push(registration);
    if (signal !== undefined) {
      registration.signal = signal;
      registration.abort = () =>
        dropListener(handle, name, phase, registration);
      signal.algorithms.add(registration.abort);
    }
    reconcile(handle, name);
    return undefined;
  }

  /**
   * `removeEventListener`. Capture is part of the identity, so a bubble-phase
   * removal leaves a capture registration of the same callback alone.
   */
  function removeListener(
    handle: Handle,
    eventName: unknown,
    callback: unknown,
    options: unknown,
  ): undefined {
    const name = String(eventName).toLowerCase();
    const settings = (options ?? undefined) as
      | Record<string, unknown>
      | undefined;
    const phase = settings?.['capture'] ? CAPTURE : BUBBLE;
    const registration = listenersOf(handle)?.get(name)?.[phase].find(
      (registration) => registration.callback === callback,
    );
    if (registration !== undefined) {
      dropListener(handle, name, phase, registration);
    }
    return undefined;
  }

  /**
   * Takes one registration out, by identity: what `removeEventListener` does
   * once it has found it, and what its `signal` does when it aborts.
   */
  function dropListener(
    handle: Handle,
    name: string,
    phase: typeof CAPTURE | typeof BUBBLE,
    registration: Registration,
  ): undefined {
    const list = listenersOf(handle)?.get(name)?.[phase];
    const index = list === undefined ? -1 : list.indexOf(registration);
    if (list === undefined || index === -1) {
      return undefined;
    }
    // Marked as well as spliced, because a dispatch in progress iterates a
    // copy: the standard says a listener removed by an earlier one must not
    // run, and the copy alone cannot know that.
    list.splice(index, 1);
    registration.removed = true;
    if (registration.abort !== undefined) {
      registration.signal?.algorithms.delete(registration.abort);
    }
    reconcile(handle, name);
    return undefined;
  }

  /**
   * `__AddEvent`'s registration, shared with `__SetEvents`.
   *
   * The identity is (element, slot, kind, name) — the slot being the one `type`
   * selects and the kind being what the handler *is* — so a second call with a
   * handler of the same kind replaces the first outright, type included. That
   * is `insert_or_assign` on native Lynx's event map, and it is what ReactLynx's
   * per-slot updater relies on: it rewrites the same binding on every render
   * rather than removing and re-adding it. A handler of the *other* kind is
   * left alone, which is what lets a `main-thread:bindtap` worklet and a
   * `bindtap` background handler coexist on one element and both run.
   *
   * A nullish handler is the removal, matching `FiberAddEvent`'s
   * empty-callback branch, and it removes both kinds — web-core's `__AddEvent`
   * clears its cross-thread map and its worklet map on that one branch.
   */
  function addEvent(
    handle: Handle,
    eventType: unknown,
    eventName: unknown,
    handler: unknown,
  ): undefined {
    const name = fileEvent(handle, eventType, eventName, handler);
    if (name !== undefined) {
      reconcile(handle, name);
    }
    return undefined;
  }

  /**
   * Files one handler for one element, event name and Lynx dispatch form.
   *
   * Two handler kinds are filed, in separate maps, so a call of one kind never
   * clears the other:
   *
   * - a **worklet** (`{ type: "worklet", value }`, what `main-thread:bind*`
   *   compiles to) runs here, through the `runWorklet` the card's own worklet
   *   runtime installs on this realm;
   * - a **string** is a background-thread handler *name*, published with an
   *   event snapshot through the MTS runtime. A `catch` form ends the walk
   *   here before the background handler receives it.
   *
   * A nullish handler clears both kinds. Anything else that is not nullish — a
   * callable above all — is ignored outright, which is what web-core does
   * with it.
   *
   * `global-bindEvent` is filed in its own slot and listed in [`globalNodes`].
   * Its pass is not over the event path: every global registration for the
   * name is delivered once both path passes have finished, in registration
   * order, whether or not a `catch` ended the walk over the path.
   */
  function __AddEvent(
    element: unknown,
    eventType: unknown,
    eventName: unknown,
    handler: unknown,
  ): undefined {
    return addEvent(element as Handle, eventType, eventName, handler);
  }

  /**
   * The *string* handler filed for one name, or undefined when the filed one
   * belongs to a different dispatch form — the type check `FiberGetEvent`
   * performs, which is only meaningful because the map is keyed by name alone.
   *
   * The string kind only: web-core's `get_event` reads its cross-thread map
   * and never its worklet one, so an element carrying only a worklet for a
   * name answers undefined here. `__GetEvents` is what reports both.
   *
   * The arguments are (name, type), the reverse of `__AddEvent`'s
   * (type, name). Both native Lynx and web-core order them this way.
   */
  function __GetEvent(
    element: unknown,
    eventName: unknown,
    eventType: unknown,
  ): unknown {
    const type = String(eventType).toLowerCase();
    const name = String(eventName).toLowerCase();
    const slot = type === GLOBAL_BIND ? GLOBAL : STATIC;
    const filed = handlersOf(element as Handle)?.[slot][STRING_HANDLER].get(
      name,
    );
    if (filed === undefined || filed.type !== type) {
      return undefined;
    }
    return filed.handler;
  }

  /**
   * Every handler filed on one element: the path slot before the global one,
   * and within a name the string kind before the worklet kind, which is the
   * order web-core's `get_events` pushes its two maps in.
   *
   * The three references disagree on the shape: native Lynx returns a record
   * of name to array, web-core's WASM returns records spelled
   * `event_name`/`event_type`/`event_handler`, and the PAPI type both declare
   * says `{ type, name, function }[]`. The declared shape wins here, because
   * it is the only one that makes `__SetEvents(e, __GetEvents(e))` a faithful
   * round trip — the one property any caller could rely on.
   */
  function __GetEvents(
    element: unknown,
  ): { type: string; name: string; function: unknown }[] {
    const maps = handlersOf(element as Handle);
    if (maps === undefined) {
      return [];
    }
    const events: { type: string; name: string; function: unknown }[] = [];
    for (const slot of maps) {
      // A name is reported once, at the position its first filing gave it,
      // with both kinds together — the string one first.
      const names = new Set([
        ...slot[STRING_HANDLER].keys(),
        ...slot[WORKLET_HANDLER].keys(),
      ]);
      for (const name of names) {
        for (const kind of slot) {
          const filed = kind.get(name);
          if (filed !== undefined) {
            events.push({
              type: filed.type,
              name: filed.name,
              function: filed.handler,
            });
          }
        }
      }
    }
    return events;
  }

  /**
   * Replaces every handler on one element.
   *
   * `FiberSetEvents` clears the element's maps before it adds, and this does
   * too. web-core's version only loops `__AddEvent`, so a name absent from
   * the new list keeps its old handler; that is a divergence in web-core, not
   * a semantic worth carrying, because it makes the PAPI unable to express
   * the removal its name promises.
   *
   * An entry whose `name` or `type` is not a string is skipped, as native
   * does, and a non-array clears and stops.
   *
   * Every name the element held or is handed is reconciled once, after the
   * whole replacement: what the host is told describes the element before and
   * after the call, not the empty element between the clear and the adds. So a
   * name handed back is neither reported removed nor added again, a
   * `global-bindEvent` handed back keeps its delivery position, and an element
   * that keeps a `uiappear` handler is not unregistered from exposure and
   * registered again — which would have made a visible element hear
   * `uiappear` a second time.
   */
  function __SetEvents(element: unknown, events: unknown): undefined {
    const handle = element as Handle;
    const names = new Set<string>();
    const maps = handlersOf(handle);
    if (maps !== undefined) {
      for (const slot of maps) {
        for (const kind of slot) {
          for (const name of kind.keys()) {
            names.add(name);
          }
          kind.clear();
        }
      }
    }
    if (Array.isArray(events)) {
      for (const event of events) {
        const record = event as Record<string, unknown>;
        if (
          typeof record?.['name'] !== 'string'
          || typeof record['type'] !== 'string'
        ) {
          continue;
        }
        const name = fileEvent(
          handle,
          record['type'],
          record['name'],
          record['function'],
        );
        if (name !== undefined) {
          names.add(name);
        }
      }
    }
    for (const name of names) {
      reconcile(handle, name);
    }
    return undefined;
  }

  /**
   * Files a list element's recycling callbacks, replacing whatever
   * `__CreateList` or an earlier call left. ReactLynx passes null for all
   * three when it tears a list down.
   *
   * Storage only; [`updateListInfo`] is the reader, and it reads the handle
   * fresh in its microtask, so a call landing after the operations were
   * written is the one that serves them.
   */
  function __UpdateListCallbacks(
    list: unknown,
    componentAtIndex: unknown,
    enqueueComponent: unknown,
    componentAtIndexes: unknown,
  ): undefined {
    (list as Handle)[listCallbacksSymbol] = {
      componentAtIndex,
      enqueueComponent,
      componentAtIndexes,
    };
    return undefined;
  }

  /**
   * An event's `target`/`currentTarget`: web-core's descriptor shape,
   * `{ dataset, id, uid }` plus the live handle.
   *
   * `dataset` is [`datasetOf`]'s answer. Every worklet and every
   * `__AddEventListener` closure sees it, which is what web-core's
   * `generateTargetObject` gives them; publishing to the background thread
   * reads the same object.
   *
   * `elementRefptr` is the handle itself, which a main-thread callback is
   * entitled to — it is in the same realm and already holds one. Background
   * delivery drops it, since no handle crosses a thread.
   *
   * A node the host routed an event to is connected, and a connected element's
   * handle is held by its parent's up to the permanent page handle, so one
   * exists. If it does not, the ownership graph and the tree disagree: the
   * event cannot name what it happened to, and nothing this file could return
   * would be better than saying so.
   *
   * The one node kind that is connected and yet unnameable is a UA component's
   * shadow content, which script never sees. The host never sends one: it
   * drops every step at shadow content from the path, so an event at a shadow
   * node starts at its host, retargeted, which is also what a browser reports
   * as the target to every listener outside the shadow tree.
   */
  function targetInfoForHandle(
    nodeId: number,
    handle: Handle,
  ): TargetInfo {
    // The document node has no attributes, and the host's attribute members
    // throw for a node that is not an element.
    if (nodeId === documentNodeId) {
      return { dataset: {}, id: null, uid: nodeId, elementRefptr: handle };
    }
    return {
      dataset: datasetOf(nodeId, handle),
      id: idOf(handle),
      uid: nodeId,
      elementRefptr: handle,
    };
  }

  function targetInfo(nodeId: number): TargetInfo {
    const handle = handleOf(nodeId) ?? placeholderHandleOf(nodeId);
    if (handle === undefined) {
      throw new Error(
        `no handle names element ${nodeId}: the element ownership graph and the tree disagree`,
      );
    }
    return targetInfoForHandle(nodeId, handle);
  }

  /**
   * One element's dataset as an event descriptor reports it: every `data-*`
   * attribute `__SetAttribute` wrote, under DOMStringMap's camelCased name,
   * with the typed values `__SetDataset`/`__AddDataset` filed merged over them
   * — native keeps those apart from the DOM strings, and the typed value wins
   * where both name the same key.
   *
   * A typed key is on the node as well, as the `data-<key>` attribute
   * [`setDatasetValue`] reflects it under. That attribute is the typed value's
   * own text and is left out here: the key answers once, typed, under the
   * spelling it was filed with, and never a second time as a string under the
   * camelCased spelling of its attribute (`fooBar` is not also `foobar`, and
   * `foo-bar` is not also `fooBar`).
   *
   * Read from the handle rather than the host. `__SetAttribute` is the one
   * writer of a `data-*` attribute that is not such a reflection — no engine
   * component writes one on an element script created — and it keeps every
   * `data-*` value it writes ([`keepsAttributeString`]) in the order the
   * element acquired the attributes, so the kept values are the node's own:
   * a primitive's string is the text it wrote, and only an object or a
   * function — whose kept copy has lost whatever `toString` it had, or whose
   * `toString` is script's to run — asks the host for that text.
   *
   * Returns `{}` immediately when the handle has had no `dataset` or `data-*`
   * attribute written (`datasetVersion === 0`), and otherwise builds fresh at
   * each use rather than caching, because web-core rebuilds the whole
   * descriptor per listener invocation and a listener that writes a `data-*`
   * attribute (or mutates `event.target.dataset`) must not leak into steps
   * after it. A node whose handle is gone has no values left on this side;
   * its attributes still answer from the host, the reflected ones among them,
   * as strings.
   */
  function datasetOf(
    nodeId: number,
    handle: Handle | undefined = handleOf(nodeId),
  ): Record<string, unknown> {
    // The document node: no attributes, and no element for the host's
    // attribute members to read.
    if (nodeId === documentNodeId) {
      return {};
    }
    if (handle !== undefined && (handle[datasetVersionSymbol] ?? 0) === 0) {
      return {};
    }
    const typed = handle?.[datasetSymbol];
    // Most elements have no typed dataset, and then nothing is reflected.
    let reflected: Set<string> | undefined;
    if (typed !== undefined && typed.size !== 0) {
      reflected = new Set(typed.keys().map(datasetAttributeName));
    }
    const attributeDataset: [string, unknown][] = [];
    const names = handle === undefined
      ? splitRecord(attributeNames(nodeId))
      : handle[attributeValuesSymbol]?.keys() ?? [];
    for (const name of names) {
      if (
        !name.startsWith('data-') || /[A-Z]/.test(name)
        || reflected?.has(name) === true
      ) {
        continue;
      }
      const kept = handle?.[attributeValuesSymbol]?.get(name);
      attributeDataset.push([
        name.slice(5).replace(
          /-([a-z])/g,
          (_, letter: string) => letter.toUpperCase(),
        ),
        handle === undefined || typeof kept === 'object'
          || typeof kept === 'function'
          ? getAttribute(nodeId, name)
          : String(kept),
      ]);
    }
    return {
      ...Object.fromEntries(attributeDataset),
      ...(handle === undefined ? {} : __GetDataset(handle)),
    };
  }

  /**
   * The Lynx `detail` of a dispatch that carries extras: the extras
   * themselves, except for the two Lynx layout events, whose detail has a
   * shape the extras channel's one primitive per key cannot carry, so it is
   * built here from what the host sent (`web-core-engine/src/lynx/layout_change.rs`).
   *
   * - `layoutchange`: the host sends `left`, `top`, `width` and `height` of the
   *   element's border box. `right` and `bottom` are their sums, derived here
   *   as `boundingClientRect`'s answer derives them; `id` is the attribute,
   *   `""` when the element carries none (native's `_idSelector ?: @""`), and
   *   `dataset` the copy `__GetDataset` hands out, as `boundingClientRect`'s
   *   answer carries it — `{}` in a realm that holds no handle for the target.
   *   Read from the target at each dispatch, so a background handler receives
   *   values only.
   * - `layout`, a `text`'s: the host sends `lineCount`, `lines` — JSON text of
   *   one flat array, `start, end, ellipsisCount` per line — and the content
   *   box's `width` and `height`, which become `{lineCount, lines: [{start,
   *   end, ellipsisCount}, ...], size: {width, height}}`.
   */
  function layoutDetailOf(
    name: string,
    extras: EventDetail,
    nodeId: number,
  ): EventDetail {
    const values = extras as Record<string, unknown>;
    if (name === LAYOUT_CHANGE_EVENT) {
      const left = Number(values['left'] ?? 0);
      const top = Number(values['top'] ?? 0);
      const width = Number(values['width'] ?? 0);
      const height = Number(values['height'] ?? 0);
      const handle = handleOf(nodeId);
      return {
        id: handle === undefined
          ? (getAttribute(nodeId, 'id') ?? '')
          : (idOf(handle) ?? ''),
        dataset: handle === undefined ? {} : __GetDataset(handle),
        width,
        height,
        left,
        top,
        right: left + width,
        bottom: top + height,
      };
    }
    if (name === TEXT_LAYOUT_EVENT && typeof values['lines'] === 'string') {
      const flat = JSON.parse(values['lines']) as number[];
      const lines = [];
      for (let at = 0; at + 2 < flat.length; at += 3) {
        lines.push({
          start: flat[at]!,
          end: flat[at + 1]!,
          ellipsisCount: flat[at + 2]!,
        });
      }
      return {
        lineCount: Number(values['lineCount'] ?? lines.length),
        lines,
        size: {
          width: Number(values['width'] ?? 0),
          height: Number(values['height'] ?? 0),
        },
      };
    }
    return extras;
  }

  /**
   * This realm's [`PageOrigin`], read once per dispatch that carries a
   * position. The page realm's page is the view, so it reads nothing. A
   * frame's card — a realm `__WebCoreWasmUsePageRoot` handed a nested page — reads
   * the border box of its frame, the host of the shadow root the nested page
   * sits in, from the base set's `boundingClientRect`: the last layout pass's,
   * ancestor scroll offsets applied and transforms ignored. A frame with no
   * box, or none at all, answers the view's origin.
   */
  function pageOrigin(): PageOrigin {
    if (pageRootHandle === undefined) {
      return VIEW_ORIGIN;
    }
    const shadowRoot = parentNode(nodeIdOf(pageRootHandle));
    const frame = shadowRoot === null ? null : parentNode(shadowRoot);
    if (frame === null) {
      return VIEW_ORIGIN;
    }
    const answer = callElementMethod(frame, 'boundingClientRect', '');
    if (typeof answer !== 'string') {
      return VIEW_ORIGIN;
    }
    const fields = splitRecord(answer);
    const x = Number(fields[1] ?? 0);
    const y = Number(fields[2] ?? 0);
    return { x: Number.isNaN(x) ? 0 : x, y: Number.isNaN(y) ? 0 : y };
  }

  /**
   * The members one `DETAIL_INPUT`, `DETAIL_COMPOSITION`, `DETAIL_FOCUS`,
   * `DETAIL_CONTENT_VISIBILITY` or `DETAIL_ANIMATION` dispatch puts on its
   * event: `InputEvent`'s
   * `inputType`, `data` and `isComposing`; `CompositionEvent.data`;
   * `FocusEvent.relatedTarget`, as the related element's descriptor or null;
   * `ContentVisibilityAutoStateChangeEvent.skipped`; the `params` web-core
   * gives an animation or a transition event, whose `animation_type` is one
   * constant for both (native Lynx's tells a transition apart). Undefined for
   * every other kind.
   */
  function editingMembers(
    kind: number,
    values: unknown[],
  ): Partial<DispatchedEvent> | undefined {
    if (kind === DETAIL_INPUT) {
      return {
        inputType: String(values[0]),
        data: values[1] === null || values[1] === undefined
          ? null
          : String(values[1]),
        isComposing: values[2] === true,
      };
    }
    if (kind === DETAIL_COMPOSITION) {
      return { data: String(values[0] ?? '') };
    }
    if (kind === DETAIL_CONTENT_VISIBILITY) {
      return { skipped: values[0] === true };
    }
    if (kind === DETAIL_ANIMATION) {
      return {
        params: {
          animation_type: 'keyframe-animation',
          animation_name: String(values[0]),
          new_animator: true,
        },
      };
    }
    if (kind === DETAIL_FOCUS) {
      const related = values[0];
      return {
        relatedTarget:
          typeof related === 'number' && handleOf(related) !== undefined
            ? targetInfo(related)
            : null,
      };
    }
    return undefined;
  }

  /**
   * The `detail` object one kind's numbers make, for an event at `target`.
   *
   * `DETAIL_EMPTY` spends none and is web-core's `error` detail exactly.
   * `DETAIL_KEY`'s values are the event's own members ([`keyMembers`]), and
   * its `detail` is `{}` too; so are `DETAIL_INPUT`'s, `DETAIL_COMPOSITION`'s
   * and `DETAIL_FOCUS`'s ([`editingMembers`]).
   * `DETAIL_EXPOSURE` spends none either: it is web-core's exposure detail,
   * read off `target` itself — the event's own target, which the host resolved
   * before it called, so its attributes answer — and is the only kind that
   * reads the target at all.
   * `DETAIL_PRESS` is `{x, y}` too; its other numbers are [`pressMembers`]'s.
   * `DETAIL_POSITION` is `{x, y}` for a pointer or touch shape, relative to
   * the realm's page (`origin`), and `{}` for a wheel (native's); its other
   * values are the event's own members ([`positionMembers`]) and the touch
   * numbers ([`touchLists`]). Extras, when the host sends any, replace all of
   * this.
   */
  function detailOf(
    kind: number,
    numbers: unknown[],
    target: number,
    origin: PageOrigin,
  ): EventDetail {
    if (
      kind === DETAIL_EMPTY || kind === DETAIL_KEY || kind === DETAIL_INPUT
      || kind === DETAIL_COMPOSITION || kind === DETAIL_FOCUS
      || kind === DETAIL_CONTENT_VISIBILITY
      || kind === DETAIL_ANIMATION
    ) {
      return {};
    }
    if (kind === DETAIL_EXPOSURE) {
      return exposureDetail(
        target,
        getAttribute(target, EXPOSURE_ID),
        getAttribute(target, EXPOSURE_SCENE) ?? '',
      );
    }
    // A wheel's `detail` is native's `{}`: its delta and position are the
    // event's own members (`positionMembers`).
    if (kind !== DETAIL_PRESS && numbers[2] !== undefined) {
      return {};
    }
    return {
      x: Number(numbers[0]) - origin.x,
      y: Number(numbers[1]) - origin.y,
    };
  }

  /**
   * The background event target: the descriptor minus the realm-local element
   * handle, which no thread but this one could name.
   *
   * Derived from the descriptor rather than recomputed from the element, so a
   * background handler is told exactly what the local listeners of the same
   * step were. An empty `id` attribute is reported as none, which is the value
   * a background handler reads for an element carrying no id at all.
   */
  function backgroundTargetInfo(
    target: TargetInfo | null,
  ): {
    dataset: Record<string, unknown>;
    id: string | null;
    uid: number;
  } | null {
    if (target === null) {
      return null;
    }
    const { elementRefptr: _handle, ...values } = target;
    return { ...values, id: values.id || null };
  }

  /**
   * What is published in place of the event: values only.
   *
   * The two stop methods are destructured out rather than overwritten with
   * `undefined`, because the transport carries an `undefined`-valued key as one
   * rather than dropping it — and the handles in `target`, `currentTarget` and
   * a focus event's `relatedTarget` are replaced with the values that describe
   * them. A touch event's three lists
   * are values already, so they cross with the rest. The copy itself is the
   * transport's, taken at send time: a new object here is only what keeps this
   * event's own later mutations, and the walk clearing `currentTarget`, out of
   * what was published.
   */
  function backgroundEvent(event: DispatchedEvent): Record<string, unknown> {
    const {
      stopPropagation: _stop,
      stopImmediatePropagation: _stopImmediate,
      ...rest
    } = event;
    const published: Record<string, unknown> = {
      ...rest,
      target: backgroundTargetInfo(event.target),
      currentTarget: backgroundTargetInfo(event.currentTarget),
    };
    if (event.relatedTarget !== undefined) {
      published['relatedTarget'] = backgroundTargetInfo(event.relatedTarget);
    }
    return published;
  }

  /**
   * Files or removes this file's [`EXPOSURE_RECORD_EVENT`] listener on
   * `handle` to match [`wantsExposureRecords`], and is called after every
   * change that can change the answer: an `exposure-id` write, a registration
   * change for `uiappear` or `uidisappear`, and a `disexposure` record.
   *
   * The listener's row in the host's listener table is what keeps the element
   * registered for exposure detection, so an element that is exposed keeps it
   * after it stops wanting it: the host sends the `disexposure` it owes under
   * the old `exposure-id` (an `exposure-id` removed or changed, the last
   * handler gone) to the element it still has registered, and only once that
   * record arrives does the listener go. An element with no `exposure-id` is
   * never recorded as exposed here ([`exposureRecordListener`]), so its
   * listener goes as soon as its last handler does.
   *
   * Filed through [`addListener`] like any closure, so the row reaches the
   * host through [`reconcile`]. No app can name the listener, so no app
   * removal takes it away, and nothing an app reads lists it.
   */
  function syncExposureListener(handle: Handle): undefined {
    const state = handle[exposureSymbol];
    if (wantsExposureRecords(handle)) {
      if (state === undefined) {
        handle[exposureSymbol] = { exposed: false };
        addListener(
          handle,
          EXPOSURE_RECORD_EVENT,
          exposureRecordListener,
          undefined,
        );
        const nodeId = nodeIdOf(handle);
        exposureRegistered.add(nodeId);
        // Registered while this realm's exposure is stopped: the host has it
        // registered and running now, so it is stopped at once, before any
        // update can report it, and waits for the resume.
        if (exposureStopped) {
          switchExposure(0, 0, new Float64Array([nodeId]).buffer);
        }
      }
    } else if (state !== undefined && !state.exposed) {
      delete handle[exposureSymbol];
      removeListener(
        handle,
        EXPOSURE_RECORD_EVENT,
        exposureRecordListener,
        undefined,
      );
      exposureRegistered.delete(nodeIdOf(handle));
    }
    return undefined;
  }

  /**
   * The elements this realm has its exposure record listener filed on, by
   * node id, in the order it filed it: the ones the host has registered for
   * this realm, which its exposure switch lists ([`__WebCoreWasmSwitchExposure`]).
   * An id leaves as its listener goes and as its handle is collected.
   */
  const exposureRegistered: Set<number> = new Set();

  /**
   * Whether this realm's exposure is stopped: between a
   * [`__WebCoreWasmSwitchExposure`] that stopped it and one that resumes it. An
   * element registered meanwhile is stopped as it is registered.
   */
  let exposureStopped = false;

  /**
   * The live handles of [`exposureRegistered`], in its order. An id whose
   * handle has died is dropped on the way past: its element is about to be
   * freed, and a record dispatched at it would reach no handle here.
   */
  function registeredExposureHandles(): Handle[] {
    const handles: Handle[] = [];
    for (const nodeId of exposureRegistered) {
      const handle = handleOf(nodeId);
      if (handle === undefined) exposureRegistered.delete(nodeId);
      else handles.push(handle);
    }
    return handles;
  }

  /**
   * This realm's exposure switch: `lynx.stopExposure({sendEvent})` (`on`
   * false) and `lynx.resumeExposure()` (`on` true), from either thread, and
   * `frame-boot.ts`'s `dispose`, which stops its card with `sendEvent`.
   *
   * It records whether the realm is stopped and hands the host
   * `switchExposure` with the ids of every element this realm registered,
   * comma-joined — its own elements and no other realm's, so a frame's card
   * stops its card alone and the page leaves every card running, as both
   * references keep one switch per card (web-core's
   * `createNativeModules.ts:19-30`, native's `LynxExposureModule.java:22-47`).
   * `sendEvent` is read by a stop alone. Answers what the host answers: how
   * many `disexposure` records the stop queued, which the host's next
   * intersection delivery entry dispatches at their elements; 0 for a resume.
   */
  function __WebCoreWasmSwitchExposure(
    on: boolean,
    sendEvent: boolean,
  ): number {
    exposureStopped = !on;
    const handles = registeredExposureHandles();
    const ids = new Float64Array(handles.length);
    for (let i = 0; i < handles.length; i += 1) {
      ids[i] = nodeIdOf(handles[i]!);
    }
    return switchExposure(on ? 1 : 0, !on && sendEvent ? 1 : 0, ids.buffer);
  }

  /**
   * The one [`EXPOSURE_RECORD_EVENT`] listener every element files: one
   * function rather than a closure per element, so it holds no element, and
   * identifies its element by the event's `currentTarget`. The event does not
   * bubble and is heard in the bubble pass, so `currentTarget` is the record's
   * own element.
   *
   * It queues web-core's entry for the element ([`queueExposureRecord`]) and
   * records whether the element is now exposed; a `disexposure` is also when a
   * listener kept past its last want ([`syncExposureListener`]) goes. An
   * element without an `exposure-id` is not recorded as exposed: no
   * `disexposure` is owed for it once its last listener goes.
   */
  function exposureRecordListener(event: DispatchedEvent): undefined {
    const current = event.currentTarget;
    if (current === null) {
      return undefined;
    }
    const handle = current.elementRefptr as Handle;
    const { exposureID, exposureScene, appeared } = event
      .detail as unknown as ExposureRecordDetail;
    const state = handle[exposureSymbol];
    if (state !== undefined) {
      state.exposed = appeared && exposureID !== null;
    }
    queueExposureRecord(
      appeared ? exposureRecords : disexposureRecords,
      appeared ? 'exposure' : 'disexposure',
      backgroundTargetInfo(current)!,
      exposureID === null ? null : String(exposureID),
      String(exposureScene),
    );
    if (!appeared) {
      syncExposureListener(handle);
    }
    return undefined;
  }

  /**
   * The one listener every `frame` files for its connection events: one
   * function rather than a closure per frame, so it holds no frame, and
   * identifies its frame by the event's `currentTarget`. It hands the change
   * to `frame.ts`, which loads the frame's card on a connection and lets
   * go of it on a disconnection.
   */
  function frameConnectionListener(event: DispatchedEvent): undefined {
    const current = event.currentTarget;
    if (current === null) {
      return undefined;
    }
    frames.frameConnectionChanged(
      current.elementRefptr,
      current.uid,
      event.type === FRAME_CONNECTED_EVENT,
    );
    return undefined;
  }

  /**
   * The records queued since the last flush, one list per global event, in
   * the order their events were dispatched.
   */
  let exposureRecords: ExposureRecord[] = [];
  let disexposureRecords: ExposureRecord[] = [];
  /** Whether a flush of the two lists is scheduled. */
  let exposureFlushScheduled = false;

  /** How many flushes have been scheduled in this realm: the last one's number. */
  let exposureFlushesScheduled = 0;

  /**
   * The callbacks waiting for a flush: each with the number of the first
   * flush it waits for, and the handles it holds until then.
   */
  let exposureFlushWaiters: {
    after: number;
    callback: () => void;
    held: Handle[];
  }[] = [];

  /**
   * Appends web-core's entry for one element to `list`, and schedules the one
   * flush that sends whatever the lists hold.
   *
   * The entry is web-core's exactly (`ExposureServices.ts:221-240`): the
   * detail's five keys at the top level beside the target's `dataset`, `type`
   * as the list's own name, one descriptor as both `target` and
   * `currentTarget` — the element's `dataset` and `id` as they are now, on a
   * detached element too — and a `detail` whose `unique-id` is `0`. The
   * `exposure-id` and `exposure-scene` are the record's, so a `disexposure`
   * names what the element was exposed under after its attributes changed.
   *
   * The flush runs as a promise job (the MTS realm has no `queueMicrotask`;
   * see [`updateListInfo`]). The host dispatches one delivery's records under
   * one microtask checkpoint, so all of them are queued before it runs, and
   * each list leaves as one global event.
   */
  function queueExposureRecord(
    list: ExposureRecord[],
    type: string,
    target: ExposureTarget,
    exposureId: string | null,
    scene: string,
  ): undefined {
    const detail = exposureDetail(target.uid, exposureId, scene);
    list.push({
      dataset: target.dataset,
      ...detail,
      type,
      target,
      currentTarget: target,
      detail: { ...detail, 'unique-id': 0 },
    });
    if (!exposureFlushScheduled) {
      exposureFlushScheduled = true;
      exposureFlushesScheduled += 1;
      void Promise.resolve().then(flushExposureRecords);
    }
    return undefined;
  }

  /**
   * Hands the queued lists to `main-thread-runtime.ts` and starts two empty ones; then
   * runs every [`__WebCoreWasmAfterExposureRecords`] callback waiting for this
   * flush, whatever the send did.
   */
  function flushExposureRecords(): undefined {
    const exposure = exposureRecords;
    const disexposure = disexposureRecords;
    exposureRecords = [];
    disexposureRecords = [];
    exposureFlushScheduled = false;
    const flush = exposureFlushesScheduled;
    try {
      runtime.__WebCoreWasmSendExposureRecords(exposure, disexposure);
    } finally {
      const due = exposureFlushWaiters.filter((waiter) =>
        waiter.after <= flush
      );
      exposureFlushWaiters = exposureFlushWaiters.filter((waiter) =>
        waiter.after > flush
      );
      for (const waiter of due) waiter.callback();
    }
    return undefined;
  }

  /**
   * Runs `callback` once this realm's next flush of exposure records — the
   * first one scheduled after this call — has handed its lists to
   * `main-thread-runtime.ts`, which posts them to the realm's BTS.
   *
   * `frame-boot.ts`'s `dispose` calls it after its card's stop queued
   * records ([`__WebCoreWasmSwitchExposure`] answered more than 0): the host
   * dispatches those records at their elements in its next intersection
   * delivery entry, whose records — the ones a `uiappear` listener queued
   * included — are all in before the first flush that entry schedules. So
   * `callback` runs once the card's last list is posted, and it is what
   * disposes of the card's BTS. Until then the handle of every element this
   * realm registered — the ones the stop listed — is held here, so no
   * collection frees an element whose record is owed, a detached one
   * included, and the flush the callback waits for comes.
   */
  function __WebCoreWasmAfterExposureRecords(
    callback: () => void,
  ): undefined {
    const held = registeredExposureHandles();
    exposureFlushWaiters.push({
      after: exposureFlushesScheduled + 1,
      callback,
      held,
    });
    return undefined;
  }

  /**
   * Runs one filed `__AddEvent` handler, or does nothing when its kind is not
   * deliverable here.
   *
   * `runWorklet` is read off the scope per delivery rather than captured:
   * it belongs to the card's own bundled worklet runtime, which installs it
   * long after this file runs, and a card with no main-thread handler never
   * installs it at all.
   */
  function runEventHandler(
    handler: unknown,
    event: DispatchedEvent,
  ): undefined {
    if (typeof handler === 'string') {
      // No component PAPI creates a non-page component_id yet. The accepted
      // parentComponentUniqueID creation argument is an element unique_id,
      // not a component_id, so these elements use the page event endpoint.
      runtime.__WebCoreWasmPublishEvent(
        undefined,
        handler,
        backgroundEvent(event),
      );
      return undefined;
    }
    if (typeof handler !== 'object' || handler === null) {
      return undefined;
    }
    const worklet = handler as Record<string, unknown>;
    if (worklet['type'] !== 'worklet') {
      return undefined;
    }
    const runWorklet = (scope as WorkletGlobal).runWorklet;
    if (typeof runWorklet === 'function') {
      runWorklet(worklet['value'], [event]);
    }
    return undefined;
  }

  /**
   * The event this realm's running `__DispatchEvent` handed the host, until
   * the host calls this realm for it ([`dispatchHostEvent`] with
   * `DETAIL_DISPATCHED`), which takes it out and walks it. A nested
   * `__DispatchEvent` — from a listener, or from code another realm's
   * listener reached through a `ShadowRealm` — leaves its own here and puts
   * back what it found when it ends, so a call for the outer event, made
   * after the nested dispatch has finished, still finds the outer event.
   */
  let pendingSynthetic: DispatchedEvent | undefined;

  /**
   * Resolves this realm's initial retargeted `event.target` from the
   * `(candidateId, parentIdOrZero)` pairs the host sent in innermost-first
   * order. A list's placeholder with no handle yet gets its first handle here
   * using the DOM parent id the host read directly from `Node::parent_id`,
   * independent of shadow `<slot>` nodes on the event path.
   */
  function resolveFirstTarget(
    values: readonly unknown[],
    offset: number,
    targetCount: number,
  ): [number, Handle] | undefined {
    for (let i = 0; i < targetCount; i += 1) {
      const candidate = Number(values[offset + 2 * i]);
      const parentId = Number(values[offset + 2 * i + 1]);
      const handle = handleOf(candidate) ?? (
        handlelessPlaceholders.size > 0 && parentId > 0
          ? placeholderHandle(parentId, candidate)
          : undefined
      );
      if (handle !== undefined) {
        return [candidate, handle];
      }
    }
    return undefined;
  }

  /**
   * Runs one host-planned segment of a dispatch in this realm.
   *
   * The host drives the engine's `EventWalk::advance_segment` and hands each
   * segment only the steps where this realm actually holds a registration for
   * `name`, in exact W3C execution order (capture root-inward, then bubble
   * target-outward), coalescing contiguous steps into one call whenever no
   * observing `CustomElement` or other realm intervenes.
   *
   * One `DispatchedEvent` serves every segment of a dispatch in this realm
   * (stored on `dispatchStack[depth]` across multi-segment splits and cleared
   * on `DISPATCH_END`). Returns a bitmask of `OUTCOME_STOPPED`,
   * `OUTCOME_IMMEDIATE`, and `OUTCOME_REPLAN | (stepIndex << 3)`.
   */
  function walkSegment(
    session: OpenDispatch,
    values: readonly unknown[],
    stepsAt: number,
    stepCount: number,
    bubbles: boolean,
    runGlobal: boolean,
    isEnd: boolean,
    depth: number,
  ): number {
    const { event, name } = session;
    const state = dispatchStateOf(event) as DispatchState;
    const prevSlot = dispatchStack[depth];
    dispatchStack[depth] = session;

    const aim = (
      node: number,
      target: number,
      phase: number,
      nodeHandle: Handle,
    ): undefined => {
      state.immediate = false;
      event.eventPhase = phase;
      event.currentTarget = targetInfoForHandle(node, nodeHandle);
      if (target === session.targetNodeId) {
        if (session.delivered) {
          event.target.dataset = datasetOf(
            session.targetNodeId,
            session.targetHandle,
          );
        }
      } else {
        session.targetNodeId = target;
        const nextTargetHandle = handleOf(target)
          ?? placeholderHandleOf(target);
        if (nextTargetHandle === undefined) {
          throw new Error(
            `no handle names element ${target}: the element ownership graph and the tree disagree`,
          );
        }
        session.targetHandle = nextTargetHandle;
        event.target = targetInfoForHandle(target, nextTargetHandle);
      }
      session.delivered = true;
      return undefined;
    };

    const runGlobalPass = (): undefined => {
      const registered = globalNodes.get(name);
      if (registered === undefined) {
        return undefined;
      }
      for (const nodeId of [...registered]) {
        const handle = handleOf(nodeId);
        if (handle === undefined) {
          continue;
        }
        const maps = handlersOf(handle);
        const published = maps?.[GLOBAL][STRING_HANDLER].get(name);
        const worklet = maps?.[GLOBAL][WORKLET_HANDLER].get(name);
        if (published === undefined && worklet === undefined) {
          continue;
        }
        aim(nodeId, session.firstTarget ?? nodeId, NONE, handle);
        if (published !== undefined) {
          runEventHandler(published.handler, event);
        }
        if (worklet !== undefined && !state.immediate) {
          runEventHandler(worklet.handler, event);
        }
      }
      return undefined;
    };

    let replanned = false;
    let replanStepIndex = 0;
    let completed = false;

    try {
      for (let i = 0; i < stepCount; i += 1) {
        if (state.stopped) {
          break;
        }
        const base = stepsAt + i * 3;
        const node = Number(values[base]);
        const target = Number(values[base + 1]);
        const packed = Number(values[base + 2]);
        const phase: 0 | 1 = (packed & 1) !== 0 ? CAPTURE : BUBBLE;
        const stepIndex = packed >>> 1;
        if (phase === BUBBLE && !bubbles && node !== target) {
          continue;
        }
        const handle = handleOf(node) ?? placeholderHandleOf(node);
        if (handle === undefined) {
          continue;
        }
        if (
          target !== session.targetNodeId
          && handleOf(target) === undefined
          && placeholderHandleOf(target) === undefined
        ) {
          throw new Error(
            `no handle names element ${target}: the element ownership graph and the tree disagree`,
          );
        }
        const staticMaps = handle[handlersSymbol]?.[STATIC];
        const published = staticMaps === undefined
          ? undefined
          : handlerInPass(staticMaps[STRING_HANDLER].get(name), phase);
        const worklet = staticMaps === undefined
          ? undefined
          : handlerInPass(staticMaps[WORKLET_HANDLER].get(name), phase);
        const list = handle[listenersSymbol]?.get(name)?.[phase];
        // Snapshot before a worklet can add another closure to this phase.
        const closures = list !== undefined && list.length > 0
          ? list.slice()
          : undefined;
        if (
          closures === undefined && published === undefined
          && worklet === undefined
        ) {
          continue;
        }
        const epochBefore = listenerOpenEpoch;
        aim(node, target, eventPhaseOf(node, target, phase), handle);
        if (
          (published !== undefined && isCatchType(published.type))
          || (worklet !== undefined && isCatchType(worklet.type))
        ) {
          event.stopPropagation();
        }
        if (published !== undefined) {
          runEventHandler(published.handler, event);
        }
        if (worklet !== undefined && !state.immediate) {
          runEventHandler(worklet.handler, event);
        }
        if (closures !== undefined && !state.immediate) {
          for (const registration of closures) {
            if (registration.removed) {
              continue;
            }
            if (registration.once) {
              removeListener(handle, name, registration.callback, {
                capture: phase === CAPTURE,
              });
            }
            registration.callback(event);
            if (state.immediate) {
              break;
            }
          }
        }
        // A stop ends the path, but a newly opened global pass still needs
        // the host's live scope check before the current session can close.
        if (listenerOpenEpoch !== epochBefore) {
          replanned = true;
          replanStepIndex = stepIndex;
          break;
        }
      }
      if (!replanned && runGlobal && bubbles && globalNodes.has(name)) {
        const savedImmediate = state.immediate;
        runGlobalPass();
        state.immediate = savedImmediate;
      }
      completed = true;
    } finally {
      event.eventPhase = NONE;
      event.currentTarget = null;
      // A throw bypasses the numeric return. Preserve propagation without
      // swallowing the exception or charging normal deliveries a host call.
      if (!completed && state.stopped) {
        listenerErrorStop(state.immediate);
      }
      if (!completed || (isEnd && !replanned)) {
        if (dispatchStack.length > depth) {
          dispatchStack.length = depth;
        }
      } else if (prevSlot !== undefined && dispatchStack[depth] === undefined) {
        dispatchStack[depth] = prevSlot;
      }
    }

    let outcome = (state.stopped ? OUTCOME_STOPPED : 0)
      | (state.immediate ? OUTCOME_IMMEDIATE : 0);
    if (replanned) {
      outcome |= OUTCOME_REPLAN | (replanStepIndex << 3);
    }
    return outcome;
  }

  /**
   * One host-planned segment of a dispatch in this realm.
   *
   * Arguments:
   * `(mode, eventName, bubbles, timestamp, targetCount, ...targetParentPairs,
   *   stepCount, ...nodeTargetPackedTriples, [extraCount, ...extras, detailKind,
   *   ...detailValues])`
   *
   * `extras` and `detail*` are present only when `mode & DISPATCH_BEGIN` is set;
   * continuation and closing segments reuse the open `DispatchedEvent` stored at
   * `dispatchStack[mode >>> 3]`.
   */
  function dispatchHostEvent(
    modeValue: unknown,
    eventName: unknown,
    bubbles: unknown,
    timestamp: unknown,
    ...rest: unknown[]
  ): number {
    const mode = Number(modeValue ?? 0);
    const isBegin = (mode & DISPATCH_BEGIN) !== 0;
    const isEnd = (mode & DISPATCH_END) !== 0;
    const runGlobal = (mode & DISPATCH_GLOBAL) !== 0;
    const depth = mode >>> 3;
    const isBubbling = Boolean(bubbles);
    const name = String(eventName).toLowerCase();

    let cursor = 0;
    const targetCount = Number(rest[cursor++] ?? 0);
    const targetsAt = cursor;
    cursor += targetCount * 2;
    const stepCount = Number(rest[cursor++] ?? 0);
    const stepsAt = cursor;
    cursor += stepCount * 3;

    if (!isBegin) {
      const session = dispatchStack[depth];
      if (session === undefined) {
        if (isEnd && dispatchStack.length > depth) {
          dispatchStack.length = depth;
        }
        return 0;
      }
      return walkSegment(
        session,
        rest,
        stepsAt,
        stepCount,
        isBubbling,
        runGlobal,
        isEnd,
        depth,
      );
    }

    const pairs = Number(rest[cursor++] ?? 0) * 2;
    const extras = pairs > 0
      ? extrasOf(rest.slice(cursor, cursor + pairs))
      : undefined;
    cursor += pairs;
    const detailKind = rest[cursor++];
    const detailNumbers = rest.slice(cursor);
    const kind = Number(detailKind);
    // This realm's own synthetic event, taken out first: a listener's nested
    // `__DispatchEvent` leaves an event of its own there.
    const dispatched = kind === DETAIL_DISPATCHED
      ? pendingSynthetic
      : undefined;
    if (kind === DETAIL_DISPATCHED) {
      pendingSynthetic = undefined;
    }
    if (dispatchStack.length > depth) {
      dispatchStack.length = depth;
    }

    const resolved = resolveFirstTarget(rest, targetsAt, targetCount);
    const firstTarget = resolved?.[0];
    const firstTargetHandle = resolved?.[1];
    if (firstTarget === undefined && !isBubbling && stepCount === 0) {
      return 0;
    }
    const targetNodeId = firstTarget ?? NaN;

    let event: DispatchedEvent;
    if (kind === DETAIL_DISPATCHED) {
      if (dispatched === undefined) {
        return 0;
      }
      dispatched.target = firstTargetHandle === undefined
        ? (null as unknown as DispatchedEvent['target'])
        : targetInfoForHandle(targetNodeId, firstTargetHandle);
      event = dispatched;
    } else {
      const stamp = Number(timestamp ?? 0);
      const origin = kind === DETAIL_POSITION || kind === DETAIL_PRESS
        ? pageOrigin()
        : VIEW_ORIGIN;
      const detail = extras !== undefined
        ? layoutDetailOf(name, extras, targetNodeId)
        : kind === DETAIL_CLONED
        ? detailNumbers[0] as EventDetail
        : detailOf(kind, detailNumbers, targetNodeId, origin);
      event = newEvent(
        name,
        firstTargetHandle === undefined
          ? (null as unknown as DispatchedEvent['target'])
          : targetInfoForHandle(targetNodeId, firstTargetHandle),
        detail,
        Number.isNaN(stamp) ? 0 : stamp,
        null,
      );
      const lists = kind === DETAIL_POSITION
        ? touchLists(detailNumbers.slice(8), origin)
        : undefined;
      if (lists !== undefined) {
        Object.assign(event, lists);
      }
      if (kind === DETAIL_POSITION) {
        const members = positionMembers(name, detailNumbers, origin);
        if (members !== undefined) {
          Object.assign(event, members);
        }
      }
      if (kind === DETAIL_PRESS) {
        Object.assign(event, pressMembers(detailNumbers, origin));
      }
      if (kind === DETAIL_KEY) {
        Object.assign(event, keyMembers(detailNumbers));
      }
      const editing = editingMembers(kind, detailNumbers);
      if (editing !== undefined) {
        Object.assign(event, editing);
      }
    }

    const session: OpenDispatch = {
      name,
      event,
      firstTarget,
      targetNodeId,
      targetHandle: firstTargetHandle,
      delivered: false,
    };
    return walkSegment(
      session,
      rest,
      stepsAt,
      stepCount,
      isBubbling,
      runGlobal,
      isEnd,
      depth,
    );
  }

  /**
   * Native's `FiberCreateEvent` (`renderer_functions.cc:1216-1255`): a new
   * event, in no dispatch yet, for [`__DispatchEvent`].
   *
   * The object is the shape every listener here is handed: `type` the name
   * lowercased, as this file files and dispatches every name; `eventPhase`
   * `NONE`; no `target` or `currentTarget` until it is dispatched; `detail`
   * the object given, by reference, `{}` for a nullish one; `timestamp` the
   * view timeline's reading now, in milliseconds (`timelineMilliseconds`), as
   * native and DOM stamp an event when it is constructed; `params` `{}`; and
   * the two stop methods. A `detail` or `options` that is neither an object nor
   * nullish is a `TypeError`, as native requires an object for both.
   *
   * `options.bubbles` and `options.composed`, both false unless given, are
   * kept in the event's hidden state and read by `__DispatchEvent`. The
   * numeric `type`, `options.capture` and `options.cancelable` are accepted
   * and ignored: the capture pass always runs, as in web-core and DOM, and
   * nothing here is cancelable (the 2026-08-17 ruling).
   */
  function __CreateEvent(
    type: unknown,
    name: unknown,
    options: unknown,
    detail: unknown,
  ): object {
    void type;
    if (
      options !== undefined && options !== null && typeof options !== 'object'
    ) {
      throw new TypeError(
        '__CreateEvent expects an object or nothing for its options',
      );
    }
    if (detail !== undefined && detail !== null && typeof detail !== 'object') {
      throw new TypeError(
        '__CreateEvent expects an object or nothing for its detail',
      );
    }
    const init = (options ?? {}) as { bubbles?: unknown; composed?: unknown };
    const lowered = String(name).toLowerCase();
    const timestamp = timelineMilliseconds();
    return newEvent(
      lowered,
      null as unknown as DispatchedEvent['target'],
      (detail ?? {}) as EventDetail,
      timestamp,
      {
        name: lowered,
        bubbles: Boolean(init.bubbles),
        composed: Boolean(init.composed),
        timestamp,
      },
    );
  }

  /**
   * Native's `FiberDispatchEvent` (`renderer_functions.cc:1257-1275`): runs an
   * event `__CreateEvent` made at `element`, synchronously, and answers `true`
   * — native answers whether the event was not cancelled, and nothing here
   * cancels.
   *
   * The host's `dispatchEvent` runs the dispatch the kernel runs for a routed
   * event: it computes the path from the element and the event's `bubbles`
   * and `composed`, runs the engine components' walk over it, and at the
   * path's top step calls every realm the listener table invites, each other
   * realm handed a structured clone of `event.detail` and this one, when it
   * is invited, handed `DETAIL_DISPATCHED`, which walks this very object
   * ([`pendingSynthetic`], [`dispatchHostEvent`]) with `event.target` the
   * target of the first step this realm holds. A `detail` the clone refuses
   * throws, before anything hears the event; what a listener throws, in any
   * realm, is reported by the host and does not reach this call.
   *
   * A value that is not a handle, or not an event `__CreateEvent` made, is a
   * `TypeError`; so is an event whose dispatch is running — DOM's
   * `InvalidStateError` for a dispatch of a dispatching event, which this
   * realm has no `DOMException` to throw. A finished event may be dispatched
   * again, and starts with its stop flags clear and no target.
   */
  function __DispatchEvent(element: unknown, event: unknown): boolean {
    if (
      typeof element !== 'object' || element === null
      || typeof (element as Handle)[nodeIdSymbol] !== 'number'
    ) {
      throw new TypeError('__DispatchEvent expects an element handle');
    }
    const state = dispatchStateOf(event);
    if (state === undefined || state.created === null) {
      throw new TypeError(
        '__DispatchEvent expects an event __CreateEvent made',
      );
    }
    if (state.dispatching) {
      throw new TypeError(
        '__DispatchEvent was given an event that is being dispatched',
      );
    }
    const created = state.created;
    const dispatched = event as DispatchedEvent;
    state.dispatching = true;
    state.stopped = false;
    state.immediate = false;
    // Set by this realm's walk, if the host calls this realm at all.
    dispatched.target = null as unknown as DispatchedEvent['target'];
    const outer = pendingSynthetic;
    pendingSynthetic = dispatched;
    try {
      // The `detail` the event holds now, which a listener may have
      // replaced: the other realms are handed a structured clone of it, and
      // a value the clone refuses throws here, at the send.
      dispatchEvent(
        nodeIdOf(element),
        created.name,
        created.bubbles,
        created.composed,
        created.timestamp,
        dispatched.detail,
      );
    } finally {
      // What was here before this call. The slot holds this event still when
      // the host did not call this realm for it, and nothing when it did.
      pendingSynthetic = outer;
      dispatched.eventPhase = NONE;
      dispatched.currentTarget = null;
      state.dispatching = false;
    }
    return true;
  }

  function __AddEventListener(
    element: unknown,
    eventName: unknown,
    callback: unknown,
    options?: unknown,
  ): undefined {
    return addListener(element as Handle, eventName, callback, options);
  }

  function __RemoveEventListener(
    element: unknown,
    eventName: unknown,
    callback: unknown,
    options?: unknown,
  ): undefined {
    return removeListener(element as Handle, eventName, callback, options);
  }

  /**
   * Native Lynx takes the event object here, and so does this: the object
   * carries the methods, so the PAPI form is the same call by another name.
   */
  function __StopPropagation(event: unknown): undefined {
    (event as { stopPropagation?: () => void })?.stopPropagation?.();
    return undefined;
  }

  function __StopImmediatePropagation(event: unknown): undefined {
    (event as { stopImmediatePropagation?: () => void })
      ?.stopImmediatePropagation?.();
    return undefined;
  }

  /**
   * The page handle, or undefined before `__CreatePage` minted one.
   *
   * web-core's is `() => page`, the same binding its `__CreatePage` assigns, so
   * a card that asks before it has rendered gets nothing rather than an error.
   * ReactLynx's worklet runtime caches the answer and tests it for truth, which
   * is the contract that shape serves.
   */
  function __GetPageElement(): object | undefined {
    return pageHandle;
  }

  /**
   * The handles of `selector`'s matches under `element`, **excluding**
   * `element` itself.
   *
   * Root-exclusive because this is `Element.querySelector`'s scope, which is
   * what web-core implements these two members with. The `queryElementIds`
   * host member is also SelectorQuery's primitive, whose scope is Lynx's
   * inclusive one, so the exclusion is asked for explicitly.
   *
   * A selector the host refuses throws its error, as `querySelector` throws a
   * `SyntaxError` for one. A match with no live handle throws for the reason
   * `__GetChildren` does: no second handle is ever minted for a node whose
   * first has died. A list's placeholder that has no handle yet gets its
   * first.
   */
  function queryHandles(
    element: unknown,
    selector: unknown,
    firstOnly: 0 | 1,
  ): Handle[] {
    const ids = new Float64Array(
      queryElementIds(
        nodeIdOf(element),
        String(selector),
        firstOnly,
        0,
      ),
    );
    const handles: Handle[] = new Array(ids.length);
    for (let i = 0; i < ids.length; i += 1) {
      const nodeId = ids[i]!;
      const handle = handleOf(nodeId) ?? placeholderHandleOf(nodeId);
      if (handle === undefined) {
        throw new Error(
          `a queried live node has no handle: element ${nodeId}`,
        );
      }
      handles[i] = handle;
    }
    return handles;
  }

  /**
   * The first match of `selector` under `element`, or undefined.
   *
   * `params` — web-core's `{ onlyCurrentComponent? }` — is accepted and
   * ignored, as web-core ignores it: it scopes the query to the element's own
   * component, and no component PAPI creates a non-page component yet.
   */
  function __QuerySelector(
    element: unknown,
    selector: unknown,
    params?: unknown,
  ): object | undefined {
    void params;
    return queryHandles(element, selector, 1)[0];
  }

  /** Every match of `selector` under `element`, in tree order. */
  function __QuerySelectorAll(
    element: unknown,
    selector: unknown,
    params?: unknown,
  ): object[] {
    void params;
    return queryHandles(element, selector, 0);
  }

  /**
   * Commits the tree. `element` is accepted and ignored: a flush commits the
   * whole document, as native's does for the page. `options` is ReactLynx's
   * flush options: its `pipelineOptions.pipelineID` names the pipeline this
   * flush ends and its `__lynx_timing_flag` a flag the flush reports, both
   * handed to the host as primitives (`0` and `""` for none), which binds
   * them to the frame this flush commits.
   *
   * A list cell's flush commits nothing. `componentAtIndex` flushes each cell
   * it builds with the cell's `listID` (`snapshot/list/list.ts`), which native
   * answers by laying that one cell out for the list to measure; here a commit
   * lays out the whole document, so a list of a thousand cells would commit a
   * thousand times in one task. Nothing reads the cell back before the task
   * ends, and the entry's epilogue commits whatever the task left, once — as a
   * browser renders web-core's cells at its next frame.
   */
  function __FlushElementTree(
    ...args: [element?: unknown, options?: unknown]
  ): undefined {
    // Rest parameters keep the binding's arity at web-core's 0.
    const [, options] = args;
    const flushOptions = options as
      | {
        pipelineOptions?: { pipelineID?: unknown };
        __lynx_timing_flag?: unknown;
        listID?: unknown;
      }
      | null
      | undefined;
    if (flushOptions?.listID !== undefined) {
      return undefined;
    }
    const pipeline = Number(flushOptions?.pipelineOptions?.pipelineID ?? 0);
    const flag = flushOptions?.__lynx_timing_flag;
    flushElementTree(
      Number.isSafeInteger(pipeline) && pipeline > 0 ? pipeline : 0,
      typeof flag === 'string' ? flag : '',
    );
    return undefined;
  }

  return {
    CSSStyleValue: CSSStyleValue,
    Document,
    __AddDataset,
    __AddEvent,
    __AddEventListener,
    __AddInlineStyle,
    __AppendElement,
    __CreateElement,
    __CreateEvent,
    __CreateFrame,
    __CreateImage,
    __CreateList,
    __CreatePage,
    __CreateRawText,
    __CreateScrollView,
    __CreateText,
    __CreateView,
    __CreateWrapperElement,
    __DispatchEvent,
    __ElementAnimate,
    __FlushElementTree,
    __GetAttributeByName,
    __GetAttributeNames,
    __GetChildren,
    __GetComputedStyleByKey,
    __GetDataset,
    __GetElementUniqueID,
    __GetEvent,
    __GetEvents,
    __GetID,
    __GetPageElement,
    __GetTag,
    __InsertElementBefore,
    __InvokeUIMethod,
    __QuerySelector,
    __QuerySelectorAll,
    __RemoveElement,
    __RemoveEventListener,
    __ReplaceElement,
    __ReplaceElements,
    __SetAttribute,
    __SetCSSId,
    __SetClasses,
    __SetDataset,
    __SetEvents,
    __SetID,
    __SetInlineStyles,
    __StopImmediatePropagation,
    __StopPropagation,
    __SwapElement,
    __UpdateListCallbacks,
    __WebCoreWasmAfterExposureRecords,
    __WebCoreWasmComputedStyleMap,
    __WebCoreWasmDispatchEvent: dispatchHostEvent,
    __WebCoreWasmHandleOf,
    __WebCoreWasmSwitchExposure,
    __WebCoreWasmUsePageRoot,
  };
}
