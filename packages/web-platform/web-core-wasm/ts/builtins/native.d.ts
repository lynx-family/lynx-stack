// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/**
 * Whether the sources are built for a host that draws the page's elements
 * outside the realm, from the output of the engine's layout. It is no
 * global of a realm: every build replaces the name with `true` or `false`, so a
 * branch on it is written with the name first and is absent from the text of the build it is false in.
 */
declare const LAYOUT_OUTPUT: boolean;

/**
 * The native functions exported by `web-core-wasm-internal:host`. They speak DOM
 * vocabulary over numeric `NodeId`s and own the document and style/layout
 * commit; misuse crashes at this boundary instead of being validated.
 */
interface WebCoreWasmNative {
  /**
   * Builds the realm's one document out of the five page switches, in
   * `PageConfig`'s order, and the view's own resources, which never reach
   * this realm: its metrics, its fonts and its style pool.
   *
   * It never waits. The view's author stylesheets are not mounted here: the
   * first `flushElementTree` mounts them, in the order the view listed them.
   * A switch that is not a boolean, and a realm that already has a document,
   * both throw.
   *
   * Returns the `NodeId` of the document node, the target of the document's
   * own events (`selectionchange`).
   */
  createDocument(
    defaultDisplayLinear: boolean,
    defaultOverflowVisible: boolean,
    enableCssSelector: boolean,
    enableJSDataProcessor: boolean,
    enableCssInheritance: boolean,
  ): number;
  /**
   * Returns the `NodeId` of the document's permanent `page`, in every realm.
   * A frame's `ShadowRealm` child does not call it: its `__CreatePage`
   * answers the nested page `web-core-wasm:frame-boot` named.
   */
  createPage(): number;
  /** Creates a detached element and returns its `NodeId`. */
  createElement(tag: string): number;
  /**
   * Creates a detached `raw-text` element with its initial `text` attribute
   * in one call, validating `text` before allocating the node.
   */
  createRawText(text: string): number;
  setAttribute(nodeId: number, name: string, value: string): void;
  /**
   * Sets (`cssId !== 0`) or removes (`cssId === 0`) the `l-css-id` attribute
   * on every element in `idsBuffer` (packed native-endian `f64` node ids),
   * validating all ids before applying any mutation.
   */
  setCssIds(idsBuffer: ArrayBuffer, cssId: number): void;
  /**
   * Replaces the whole inline declaration block from alternating property
   * name and value strings. Passing no pairs leaves an empty `style`
   * attribute.
   */
  setInlineStyles(nodeId: number, ...declarations: string[]): void;
  setInlineStyleProperty(nodeId: number, name: string, value: string): void;
  supportsStyleProperty(name: string): boolean;
  /**
   * The `NodeId`s matching `selector` under `root`, packed as native-endian
   * `f64` values in an `ArrayBuffer` (empty buffer for no match).
   * `includeRoot` picks the scope: `1` is Lynx's SelectorQuery, which
   * considers `root` itself first, `0` is `Element.querySelector`'s, which
   * does not.
   */
  queryElementIds(
    root: number,
    selector: string,
    firstOnly: 0 | 1,
    includeRoot: 0 | 1,
  ): ArrayBuffer;
  removeAttribute(nodeId: number, name: string): void;
  /** The attribute's value, or null when the element does not carry it. */
  getAttribute(nodeId: number, name: string): string | null;
  /** The element's local name, verbatim as it was created. */
  tagName(nodeId: number): string;
  /**
   * Every attribute name the element carries, in acquisition order, as one
   * record payload: a flat sequence of `<utf16Length>:<text>` fields, one per
   * name. Empty when the element carries none.
   */
  attributeNames(nodeId: number): string;
  /**
   * Dispatches one Lynx UI method by name on the element, with `params` as
   * JSON text — the empty string for `boundingClientRect`, which reads
   * none — and answers either a status code or the method's data as a
   * record. Every name is asked of the element's kind first (its
   * component's `CustomElement::invoke`) and, when the kind has no
   * method of that name, of the base set every element has
   * (`boundingClientRect`, `scrollIntoView`, `scrollTo`, `scrollBy`,
   * `focus`, `blur`); the host matches no name itself. The base `focus` and
   * `blur` answer `0` on every element and change nothing on one that is
   * not a `contenteditable` editing host:
   *
   * - `3` (`METHOD_NOT_FOUND`): neither the element's kind nor the base set
   *   has a method of that name. `takeScreenshot` is among them.
   * - `4` (`PARAM_INVALID`): the method refused `params` and did nothing.
   * - `7` (`INVALID_STATE_ERROR`): the element's state refused the method
   *   (a dialog's `InvalidStateError`), and it did nothing.
   * - `8` (`OPERATION_ERROR`): the method ran and its operation failed.
   * - `0` (`SUCCESS`): the method ran and has no data to answer.
   * - a string: a record (`web-core-wasm:record`) whose first field is the status
   *   code `0` and whose remaining fields are the method's data, as the
   *   method wrote them. Six methods answer one: `boundingClientRect`,
   *   whose fields are `left`, `top`, `width`, `height` in that order, the
   *   border box in viewport CSS px as of the last completed layout pass,
   *   ancestor scroll offsets applied, transforms ignored (native's own
   *   conversion ignores them too), zeros for an element with no box; a
   *   `scroll-view`'s and a `list`'s `scrollBy`, whose fields are
   *   `consumedX`, `consumedY`, `unconsumedX`, `unconsumedY` in that order;
   *   a `scroll-view`'s `getScrollInfo`, whose fields are `scrollX`,
   *   `scrollY`, `scrollRange`, `maxScrollOffset` in that order; a `list`'s
   *   `getScrollContainerInfo`, whose fields are `scrollTop`, `scrollLeft`,
   *   `scrollHeight`, `scrollWidth` in that order; a `list`'s
   *   `getVisibleCells`, whose first field is the number of cells, followed
   *   by seven fields per cell: `id`, `itemKey` (both strings, empty when
   *   the cell carries no such attribute), `index`, `left`, `top`, `right`,
   *   `bottom`; and a `text`'s `getTextBoundingRect`, whose first field is
   *   the number of boxes, followed by `left`, `top`, `width`, `height` per
   *   box. Every numeric field is CSS px but `index` and the counts.
   *
   * `selectTab({index, smooth = true})` exists on `viewpager` and
   * `x-viewpager-ng` only: it scrolls the pager's element child number
   * `index` (truncated) into view at the pager's inline start edge,
   * smoothly unless `smooth` is falsy; an `index` that is not a number, is
   * negative, or names no page is code 4 and moves nothing.
   *
   * `scrollTo({index, smooth = true})` on `x-swiper` is the swiper's own
   * overload: it scrolls the swiper's element child number `index`
   * (truncated) into view in its shadow `#content`, at the item's snap
   * position, smoothly unless `smooth` is falsy; an `index` that is not a
   * number, is negative, or names no item is code 4 and moves nothing.
   * Android's `direction` is not read.
   *
   * `scrollTo({index?, offset = 0, smooth = false})`, `scrollBy({offset})`
   * and `getScrollInfo()` exist on `scroll-view` only, on the axis its
   * `scroll-x` / `scroll-orientation` attributes scroll. `scrollTo` scrolls
   * to the `index`th element child's position plus `offset` (a number in
   * px, or a `px`/`rpx`/`ppx` string), or to `offset` alone without an
   * `index`, clamped to the range, smoothly when `smooth` is truthy; an
   * index naming no child is code 4. `scrollBy` scrolls by a numeric
   * `offset` at once and answers what it consumed; `getScrollInfo` answers
   * the offset and the axis's maximum offset.
   *
   * `autoScroll({rate, start = false, autoStop = true})` exists on
   * `scroll-view` and `list`, on the axis the tag scrolls. With a truthy
   * `start` it moves that axis at `rate` CSS px per second (a number, or a
   * `px`/`rpx`/`ppx` string; negative toward the start edge) until the edge
   * it moves toward, where it ends unless `autoStop` is `false`, in which
   * case it goes on when the content grows; a zero, missing or unreadable
   * `rate` is code 4 and changes nothing. Without `start` it ends the
   * auto-scroll where it stands. It yields to a finger and to every other
   * scroll and goes on afterwards; `scrollTo` and `scrollBy` do not end it.
   * Always `0` and no data otherwise.
   *
   * `scrollToPosition({position, index?, itemKey?, offset = 0, alignTo =
   * "top", smooth = false})`, `scrollBy({offset})`,
   * `getScrollContainerInfo()` and `getVisibleCells()` exist on `list`
   * only, on the axis its `scroll-orientation` attribute scrolls.
   * `scrollToPosition` scrolls to the list's cell named by a
   * string `itemKey` that equals a cell's `item-key`, else by `index`, else
   * by `position` (truncated), aligned by `alignTo` (`"middle"`,
   * `"bottom"`, anything else `"top"`), plus `offset` (read as
   * `scroll-view`'s `scrollTo` reads it), clamped to the range, smoothly
   * when `smooth` is truthy; a missing, non-numeric, negative or
   * out-of-range number is code 4. The cells are the list's element
   * children, a `wrapper` standing for its own. `scrollBy` is
   * `scroll-view`'s. `getVisibleCells` reports the `list-item` cells whose
   * border box overlaps the scrollport, `index` counting `list-item` cells,
   * the rect relative to the scrollport. `autoScroll` is `scroll-view`'s and
   * `getScrollInfo` is code 3. A `list` has no `scrollTo` of its own: the
   * base set's answers.
   *
   * `finishRefresh()`, `finishLoadMore()` and `autoStartRefresh()` exist on
   * `x-refresh-view` only, `params` unread, and always answer `0` and no
   * data. The first two smoothly scroll the view's shadow `#container` so
   * its `#content` is back at the scrollport's center, the position the
   * view opens on; `autoStartRefresh` instantly scrolls it so the first
   * header's start is at the scrollport's start, and records nothing when
   * no header has a box. `autoStartRefresh` is instant where web-core's is
   * smooth: a smooth request's target is settled onto the
   * snap positions when it is received, and the header is a snap position
   * only once it is at least 90% visible, so from rest a smooth request to
   * it would be settled back to `#content`.
   *
   * `setFoldExpanded({offset, smooth = true})` exists on
   * `scroll-coordinator` and `x-foldview-ng` only: it scrolls the
   * coordinator to `offset` (a number in px, or a `px`/`rpx`/`ppx` string)
   * clamped to its range, the header height less the toolbar height,
   * smoothly unless `smooth` is falsy, and answers `0` and no data; a
   * missing or unreadable `offset` is code 4. iOS's `getScrollInfo` is
   * code 3; its `scrollBy({offset})` is not built, so the name reaches the
   * base set's `scrollBy`, which reads no `offset`.
   *
   * `scrollIntoView({scrollIntoViewOptions: {behavior?, block?, inline?}})`
   * exists on every element: CSSOM-View's `scrollIntoView` on the nearest
   * scroll container above the element alone (`container: "nearest"`),
   * smoothly when `behavior` is `"smooth"`, with `block` (default `"start"`)
   * and `inline` (default `"nearest"`) each one of `"start"`, `"center"`,
   * `"end"` and `"nearest"`, any other value reading as `"start"`. A
   * missing `scrollIntoViewOptions` object is code 4; an element with no
   * box or no scroll container above it is code 8. It answers no data.
   *
   * `scrollTo({left?, top?, behavior?})` and `scrollBy({left?, top?,
   * behavior?})` exist on every element whose kind has no method of the
   * name: CSSOM-View's `Element.scrollTo`/`Element.scrollBy` with a
   * `ScrollToOptions` dictionary. `left` and `top` are CSS px, a value that
   * is not a finite number after Web IDL's conversion reading as 0; a
   * missing one keeps that axis for `scrollTo` and adds 0 for `scrollBy`.
   * The target clamps to the scroll range; `behavior: "smooth"` is smooth,
   * and `"auto"` and `"instant"` are instant, since there is no
   * `scroll-behavior`. A `behavior` that is present and not one of those
   * three strings, or params that are a JSON number, string or boolean, is
   * code 4 and nothing moves (web-core's answer to Web IDL's `TypeError`);
   * `null` and an array read as `{}`. An element with no box or that is no
   * scroll container does nothing. Otherwise both answer `0` and no data. A `scroll-view`'s and an `x-swiper`'s own `scrollTo`, and a
   * `scroll-view`'s own `scrollBy`, are asked first and answer instead.
   *
   * `getTextBoundingRect({start, end})` exists on `text` only: the boxes
   * the source range `[start, end)` of the paragraph the element
   * establishes occupies, in UTF-16 units of its text (an inline image or
   * view counting one), one box per line the range shows content on, from
   * the first selected glyph's left edge to the last one's right edge with
   * the line's top and height, in viewport CSS px (the space
   * `boundingClientRect` answers in; `relativeTo` is not read). `start`
   * and `end` must be numbers, are truncated toward zero, and must then be
   * non-negative with `start <= end`, else code 4. `start == end` answers
   * one zero-width box at the content box's origin, as tall as the line
   * holding `start`. A range past the text's end, a range that shows no
   * content (text past a truncation cut, the whitespace a soft wrap
   * consumed), a nested `text` (a run of its ancestor's paragraph) and an
   * element with no box are code 8. `getSelectedText` and
   * `setTextSelection` are code 3: there is no text selection model.
   *
   * `show`, `showModal`, `close` and `requestClose` exist on `dialog` only:
   * HTML's `HTMLDialogElement` methods, `params` unread. `close` and
   * `requestClose` queue their events for an entry of their own.
   *
   * Runs no style, layout or paint: it reads the last completed pass, and
   * user code decides when to flush.
   *
   * A host built with `LAYOUT_OUTPUT` may answer a `Promise` of the finished
   * `{code, data}` instead, whose codes and data are that host's: `data` goes
   * to the caller as it is, and the caller hears of it when the promise
   * settles. The two callers inside `web-core-wasm:element` that need a rectangle in
   * the same call (a list sizing its next run, a frame's card reading its
   * origin) read a promise as an element with no box. Any other host never
   * answers one.
   */
  callElementMethod(
    nodeId: number,
    method: string,
    params: string,
  ): string | number | Promise<{ code: number; data: unknown }>;
  /**
   * web-animations-1's `Element.animate()` over the element, with the
   * timing dictionary already converted: `duration`, `delay` and
   * `iterations` in milliseconds and counts, `direction` a
   * `PlaybackDirection` and `fill` a `FillMode` value, `easing` an
   * `<easing-function>`. Each keyframe follows as its offset (a number, or
   * `null`), its easing (a string, or `null`), the count of its property
   * pairs, and the pairs: an IDL attribute name (`backgroundColor`) and its
   * value, both strings.
   *
   * Answers the animation's id, or the message of the `TypeError` the
   * standard throws for the call. The animation starts at the next style
   * flush and runs on the document timeline; nothing here flushes.
   */
  animateElement(
    nodeId: number,
    duration: number,
    delay: number,
    iterations: number,
    direction: string,
    fill: string,
    easing: string,
    ...keyframes: (number | string | null)[]
  ): number | string;
  /**
   * `Animation.play()`: a finished animation runs again from its start. An
   * id that names no animation does nothing.
   */
  playAnimation(id: number): void;
  /** `Animation.pause()`. */
  pauseAnimation(id: number): void;
  /** `Animation.cancel()`: the id names nothing afterwards. */
  cancelAnimation(id: number): void;
  /**
   * `Animation.finish()`. Answers the message of the `InvalidStateError` the
   * standard throws for an animation that repeats forever.
   */
  finishAnimation(id: number): string | undefined;
  /**
   * The caller no longer holds the id, as script that drops its last
   * reference to an `Animation`: the id names nothing afterwards, and the
   * animation goes once it no longer contributes to the element's style (at
   * once when it has finished without a fill or been replaced; a running or
   * filling one keeps its effect until then).
   */
  releaseAnimation(id: number): void;
  /**
   * The element's computed style as one record payload: a flat sequence of
   * `<utf16Length>:<text>` fields, name then value, two per property.
   *
   * The whole style is every author-facing longhand followed by every custom
   * property present, each group sorted by code point; a non-empty
   * `properties` — a comma-separated name list — asks for those names only,
   * in which case an unknown or shorthand name is simply absent from the
   * answer rather than an error.
   *
   * `resolved` `1` substitutes CSSOM resolved values — the used px of the
   * last layout pass — for `width`, `height`, `margin-*` and `padding-*`
   * when the element has a box; `0` reports computed values throughout.
   * Empty before the first flush. Runs no flush.
   */
  getComputedStyleMap(
    nodeId: number,
    properties: string,
    resolved: 0 | 1,
  ): string;
  /**
   * The `NodeId`s of the element's element children, in tree order, packed as
   * native-endian `f64` values in an `ArrayBuffer`. Empty when the element
   * has no element children. Child *nodes* that are not elements, such as the
   * text node a `raw-text` reflects, are not in it.
   */
  childElementIds(nodeId: number): ArrayBuffer;
  /** The parent's `NodeId`, or null for a detached element. */
  parentNode(nodeId: number): number | null;
  /**
   * The node's position in its parent's child list, nodes of every kind
   * counted, or -1 for a detached element. Kept on the node, so O(1).
   */
  childIndex(nodeId: number): number;
  /**
   * How far the scroller's `content-visibility: auto` relevance region
   * reaches past one of its children, as one record payload of four decimal
   * numbers in CSS px: `ahead_x`, `behind_x`, `ahead_y`, `behind_y`. The
   * region is the offset range the next commit decides relevance against —
   * the encode window around the scroller's offset, stretched toward where a
   * fling, a glide or a pending scroll request is carrying it — and `ahead`
   * is the distance from the child's start edge to the region's far edge,
   * `behind` from the region's near edge to the child's end edge, both read
   * on the child's border box in the scroller's unscrolled coordinates.
   * Empty when the scroller is no rendered scroll container or the child has
   * no rendered box. A stale or non-element id on either side throws.
   *
   * Runs no style, layout or paint: it reads the last completed pass, as
   * `boundingClientRect` does.
   */
  scrollRelevanceSpan(scrollerId: number, childId: number): string;
  /** Reparenting insert; appends when `reference` is null. */
  insertBefore(parent: number, child: number, reference: number | null): void;
  /**
   * Detaches `child` from its parent; a no-op when already detached. Frees
   * nothing: the handle that names the child still holds it.
   */
  removeElement(child: number): void;
  /**
   * Replaces `oldElement` in place, leaving it detached — and live, held by
   * its handle.
   */
  replaceElement(newElement: number, oldElement: number): void;
  /**
   * Coalesced `ChildNode.replaceWith`: without `oldIds`, validates `parent` and
   * all `newIds`, appends all `newIds` under `parent`, and returns `parent`;
   * with `oldIds`, ignores `parent`, validates all `oldIds` (unique,
   * removable) and `newIds` before mutating, detaches `oldIds[1..]`, inserts
   * `newIds` where `oldIds[0]` stands under its actual parent, detaches
   * `oldIds[0]`, and returns that parent (or `null` if `oldIds[0]` was
   * detached). A new id may be an old one, which then stays. Both id lists are
   * packed native-endian `f64`s.
   */
  replaceElements(
    parent: number,
    newIds: ArrayBuffer,
    oldIds: ArrayBuffer,
  ): number | null;
  /** Exchanges two distinct attached elements, in or across parents. */
  swapElement(childA: number, childB: number): void;
  /**
   * Creates one placeholder `list-item` per position under `list`, carrying
   * `l-list-placeholder` and, where its key is a string, `item-key`, and
   * answers their `NodeId`s as packed native-endian `f64`s, in order.
   *
   * `positions` is packed native-endian `f64`s, one per placeholder, each an
   * index into `list`'s element children as the placeholders before it have
   * left them: the placeholder goes before the child there, or last when the
   * position is no such index. `itemKeys` holds one string, `null` or
   * `undefined` per position. Every argument is validated before the first
   * placeholder is created.
   */
  createPlaceholders(
    list: number,
    positions: ArrayBuffer,
    ...itemKeys: (string | null | undefined)[]
  ): ArrayBuffer;
  /**
   * Detaches `nodeId` when it is attached and frees it, as `dropElement`
   * frees a collected handle's element: for an element no handle names, a
   * list's placeholder that script is done with. Owes no collection. Throws
   * for any other element: one that is not a `list-item` carrying
   * `l-list-placeholder`, or one with element children. The check cannot
   * tell whether a handle names the placeholder, so the caller passes only
   * one it holds no handle for. In a child that called `closeRealm` it does
   * nothing.
   */
  releaseElement(nodeId: number): void;
  /**
   * Frees the element of a collected handle. Outside a shadow tree only it
   * is freed and its element children are unlinked into detached roots;
   * inside one its element children are freed with it. What no handle could
   * name — the text node a
   * `raw-text` reflects — goes with it. A `frame` takes its shadow tree with
   * it, as every element does. `placeholders`, packed native-endian `f64`s,
   * names element children no handle names, a list's placeholders; each has
   * to be a child of `nodeId`, and each that `nodeId`'s drop left a detached
   * root is freed after it. In a child that called `closeRealm` it does
   * nothing and answers `undefined`.
   */
  dropElement(nodeId: number, placeholders?: ArrayBuffer): void;
  /**
   * Commits pending mutations through style and layout.
   *
   * The first call waits for every author stylesheet the view listed and
   * mounts them in listed order before anything is styled; a sheet that
   * failed to load throws `loading stylesheet <url>: <reason>`. The same in every realm, a frame's `ShadowRealm` child
   * included.
   *
   * `pipelineId` is the `pipelineOptions.pipelineID` the flush was called
   * with, as a number (`0` for none), and `timingFlag` its
   * `__lynx_timing_flag` option (`""` for none). A flush that names a
   * pipeline carrying timestamps, carries a flag, follows a
   * `__lynx_timing_flag` attribute, a native pipeline or the realm's first
   * render records the commit's timing and binds those pipelines to the
   * frame it committed; any other flush reads one flag and records nothing.
   */
  flushElementTree(pipelineId: number, timingFlag: string): void;
  /**
   * Records that this realm listens for `eventName` on the element in the
   * passes `kinds` names, replacing what it reported there before: the or of
   * 1 (the bubble pass: `__AddEventListener`'s bubble list, `bindEvent`,
   * `catchEvent`), 2 (the capture pass: the capture list, `capture-bind`,
   * `capture-catch`) and 4 (`global-bindEvent`), at least one. Called on a
   * change of that union alone. The host keeps it in the document's listener
   * table, which decides which realms a dispatch calls, keeps the set of names the view
   * listens for, and detects an element with any registration for
   * `uiappear` or `uidisappear` for exposure. A node that is no longer live
   * registers nothing.
   */
  listenerOpened(nodeId: number, eventName: string, kinds: number): void;
  /**
   * The reverse: the realm's last registration for `eventName` on the
   * element went away. A collected element's rows leave with it, so a
   * collection calls nothing.
   */
  listenerClosed(nodeId: number, eventName: string): void;

  /** Preserve a stop when a throwing listener bypasses the normal return. */
  listenerErrorStop(immediate: boolean): void;
  /**
   * The newest reading of the view's timeline the host was handed — the
   * last frame's or vsync's — in milliseconds since the view was built, `0`
   * before the first frame: the clock every event the host dispatches is
   * stamped on. `__CreateEvent` reads it once, as it builds an event.
   */
  timelineMilliseconds(): number;
  /**
   * The host's half of `__DispatchEvent`: the dispatch the kernel runs for a
   * routed event, the same code, for an event named `eventName` (lowercased,
   * as the realm files every name) at the live element `nodeId`. It computes
   * the path from `bubbles` and `composed`, runs the engine components' walk
   * over it with an empty detail and `timestamp`, and at the path's top step
   * calls `__WebCoreWasmDispatchEvent` once in each realm the listener table
   * invites (a registration for the name on the path, or a
   * `global-bindEvent` the path reaches), the page realm first and then the
   * frames' cards in construction order, before the components on the steps
   * below it. Every realm but this one is handed `detail` — the event's own,
   * structured-cloned at this call, so a value the clone refuses throws here
   * — as a `DETAIL_CLONED` detail, or a `DETAIL_EMPTY` one for `undefined`
   * or `null`; this realm, when it is invited, is handed `DETAIL_DISPATCHED`
   * and walks the event `__DispatchEvent` left pending. No call checkpoints,
   * since this runs inside a JavaScript call. What any realm's listener
   * throws is reported as that realm's listener failure and never reaches
   * this call. A listener may call it again from inside a walk. A node that
   * is not a live element, and a timestamp that is not a finite number,
   * throw.
   */
  dispatchEvent(
    nodeId: number,
    eventName: string,
    bubbles: boolean,
    composed: boolean,
    timestamp: number,
    detail: unknown,
  ): undefined;
  /**
   * `lynx.stopExposure({sendEvent})` (`on` `0`) and `lynx.resumeExposure()`
   * (`on` `1`), as native runs them for one card: for the elements `ids`
   * names — packed native-endian `f64` node ids in an `ArrayBuffer`, empty
   * buffer for none — which are the ones the calling realm registered: only it
   * knows which elements are its own. The host keeps one stopped mark per
   * element. Stopping marks each listed element stopped, and its detection
   * stops; with `sendEvent` `1` each of them that is exposed is sent one
   * `disexposure` record and forgotten as exposed, with `0` nothing is sent
   * and the exposed record is kept. Resuming clears the mark of each listed
   * stopped element and detects it again, and one that is visible and not
   * recorded as exposed is exposed again; a listed element that is running
   * is left alone. An element no switch lists is untouched. `sendEvent` is
   * read by a stop alone.
   *
   * Answers how many records it queued, which the next intersection
   * delivery entry dispatches at their elements as `web-core-wasm:exposure`
   * events: one per listed element exposed under an `exposure-id`, for a
   * stop with `sendEvent` `1`; `0` for anything else. A host whose exposure
   * is observed outside it answers `0` always.
   */
  switchExposure(on: 0 | 1, sendEvent: 0 | 1, ids: ArrayBuffer): number;
  /**
   * Creates one of this realm's W3C intersection observers and answers its
   * number. `root` is the live element whose rect it observes against, or
   * `-1` for the implicit root, the view's viewport. `margins` is the root
   * margin, an `ArrayBuffer` of eight native-endian `f64`s, a length and a
   * unit (`0` px, `1` %) for each of top, right, bottom and left; a
   * percentage is of the root's rect. `thresholds` is an `ArrayBuffer` of
   * `f64`s from 0 to 1, in any order, `[0]` when empty. It observes nothing
   * yet. Every report of it reaches this realm's
   * `web-core-wasm:intersection-observer` as one `__WebCoreWasmIntersections(observer,
   * entries)` call from the intersection delivery entry, after the
   * document's own observers and before exposure: sixteen `f64`s per entry
   * — the target's node id, `isIntersecting` (0 or 1), the ratio, the time,
   * then the root bounds, the bounding client rect and the intersection
   * rect, each as x, y, width, height, in the view's client coordinates. A
   * root that is not a live element, a threshold outside 0 to 1 and a
   * malformed buffer throw. In a retired card realm it creates nothing and
   * answers `0`.
   */
  createIntersectionObserver(
    root: number,
    margins: ArrayBuffer,
    thresholds: ArrayBuffer,
  ): number;
  /**
   * Adds the live element `nodeId` to this realm's observer `observer`; its
   * first report follows the next update whatever its state. An observer
   * this realm did not create, or has dropped, and a node that is not a live
   * element throw. In a retired card realm it does nothing.
   */
  observeIntersection(observer: number, nodeId: number): void;
  /**
   * Drops this realm's observer `observer` with every target it observes; a
   * report already queued for it is not delivered. An observer another realm
   * created, or one already dropped, throws. A realm that goes drops all of
   * its observers, and in a retired card realm this does nothing.
   */
  dropIntersectionObserver(observer: number): void;
  /**
   * Arms one timer `delayMilliseconds` from now — repeating until cleared
   * when `repeats` — and returns the id it is armed under. The delay goes
   * through HTML's `long` conversion and nesting clamp here, so any number
   * is accepted.
   */
  setTimer(delayMilliseconds: number, repeats: boolean): number;
  /** Disarms a timer, whether or not one is armed under that id. */
  clearTimer(id: number): void;
  /**
   * The init data the view was given, a copy of this realm's own, or
   * `undefined` when it was given none. Answers once: the value is handed
   * over, not kept.
   */
  initData(): unknown;
  /** The view's global props, handed over like `initData`. */
  globalProps(): unknown;
  /**
   * The specifiers, `lynx:<name>`, of the native modules whose MTS ES module
   * (`NativeModule::esm_mts`) the view flagged `import_before_entry`, in the
   * order the view was given its modules, as one record payload: one
   * `<utf16Length>:<text>` field per specifier, empty for none. The page's
   * boot module carries the same list as literals; a `<frame>` card's boot
   * (`web-core-wasm:frame-boot`) reads it, handed down by `web-core-wasm:frame`, and
   * imports each one before the card's `root`. Answers once, like
   * `initData`, and `undefined` after that and in a `ShadowRealm`
   * child, which is handed the page realm's list instead.
   */
  nativeModuleEsmsBeforeEntry(): string | undefined;
}

declare module 'web-core-wasm-internal:host' {
  /** Initial processor name, handed over once as a plain string. */
  export function initialProcessor(): string | undefined;
  export function requestScriptFrame(pending: boolean): void;
  /**
   * Whether the view's fetcher holds a stylesheet at `url` (as the realm
   * names it, unresolved), answered synchronously from what is registered:
   * no request, no wait, no network. `true` for a fetcher that cannot tell.
   * `__LoadStyleSheet` answers `null` when this is `false`.
   */
  export function hasStyleSheet(url: string): boolean;
  export function preloadStyleSheet(url: string): void;
  /**
   * Requests the stylesheet at `url`, waits for it inside the job and mounts
   * it: on the shadow root `shadowRoot` names (a frame's, which
   * `web-core-wasm:frame-boot` mounts its card's page CSS on), or on the document
   * without one, behind the view's listed sheets. Throws for a
   * `shadowRoot` that is no live shadow root, and for a sheet that fails.
   */
  export function adoptStyleSheet(url: string, shadowRoot?: number): void;
  /**
   * Reports one diagnostic to the page,
   * named by this realm. `web-core-wasm:diagnostics` passes `"warn"`, `"error"` or
   * `"fatal"` as `level`. The host sends it itself and relays it through no
   * other realm; nothing is thrown and nothing ends.
   */
  export function reportScriptError(level: string, error: unknown): void;
  /** The `release` the page names with every later error of this thread. */
  export function setSourceMapRelease(release: string | undefined): void;
  /**
   * The same for console output, as `EngineEvent::ConsoleMessage`: `level` is
   * the console method's name.
   */
  export function logScriptMessage(level: string, message: string): void;
  export const createDocument: WebCoreWasmNative['createDocument'];
  export const createPage: WebCoreWasmNative['createPage'];
  export const createElement: WebCoreWasmNative['createElement'];
  export const createRawText: WebCoreWasmNative['createRawText'];
  export const setAttribute: WebCoreWasmNative['setAttribute'];
  export const setCssIds: WebCoreWasmNative['setCssIds'];
  export const setInlineStyles: WebCoreWasmNative['setInlineStyles'];
  export const queryElementIds: WebCoreWasmNative['queryElementIds'];
  export const supportsStyleProperty:
    WebCoreWasmNative['supportsStyleProperty'];
  export const setInlineStyleProperty:
    WebCoreWasmNative['setInlineStyleProperty'];
  export const removeAttribute: WebCoreWasmNative['removeAttribute'];
  export const getAttribute: WebCoreWasmNative['getAttribute'];
  export const tagName: WebCoreWasmNative['tagName'];
  export const attributeNames: WebCoreWasmNative['attributeNames'];
  export const callElementMethod: WebCoreWasmNative['callElementMethod'];
  export const animateElement: WebCoreWasmNative['animateElement'];
  export const playAnimation: WebCoreWasmNative['playAnimation'];
  export const pauseAnimation: WebCoreWasmNative['pauseAnimation'];
  export const cancelAnimation: WebCoreWasmNative['cancelAnimation'];
  export const finishAnimation: WebCoreWasmNative['finishAnimation'];
  export const releaseAnimation: WebCoreWasmNative['releaseAnimation'];
  export const getComputedStyleMap: WebCoreWasmNative['getComputedStyleMap'];
  export const childElementIds: WebCoreWasmNative['childElementIds'];
  export const parentNode: WebCoreWasmNative['parentNode'];
  export const childIndex: WebCoreWasmNative['childIndex'];
  export const scrollRelevanceSpan: WebCoreWasmNative['scrollRelevanceSpan'];
  export const insertBefore: WebCoreWasmNative['insertBefore'];
  export const removeElement: WebCoreWasmNative['removeElement'];
  export const replaceElement: WebCoreWasmNative['replaceElement'];
  export const replaceElements: WebCoreWasmNative['replaceElements'];
  export const swapElement: WebCoreWasmNative['swapElement'];
  export const createPlaceholders: WebCoreWasmNative['createPlaceholders'];
  export const releaseElement: WebCoreWasmNative['releaseElement'];
  export const dropElement: WebCoreWasmNative['dropElement'];
  export const flushElementTree: WebCoreWasmNative['flushElementTree'];
  /**
   * A fresh pipeline id, from one atomic increment. Every realm kind.
   */
  export function generatePipelineId(): number;
  /**
   * `_onPipelineStart`: opens the pipeline's record now. `origin` is a Lynx
   * origin name (`""` for the realm kind's own), `needTimestamps` `0` or
   * `1`; a pipeline that carries none is recorded only while something
   * observes. Every realm kind.
   */
  export function onPipelineStart(
    id: number,
    origin: string,
    dsl: string,
    stage: string,
    needTimestamps: 0 | 1,
  ): void;
  /**
   * `_markTiming`: `mtsRenderStart`/`mtsRenderEnd` are the pipeline's
   * render, every other key a framework mark. Every realm kind.
   */
  export function markPipelineTiming(id: number, key: string): void;
  /** `_bindPipelineIdWithTimingFlag`. Every realm kind. */
  export function bindPipelineTimingFlag(id: number, flag: string): void;
  /**
   * One of the realm's load milestones. In a main-thread realm:
   * `vmExecuteStart` (the load begins, of the bundle at `url`),
   * `vmExecuteEnd` and `mtsRenderStart`; the load ends at the realm's next
   * flush. Any other key does nothing and answers `false`.
   */
  export function markLoadTiming(
    key: string,
    url?: string,
  ): boolean | undefined;
  /**
   * Main-thread realms: a native update, global-props update or reload
   * arrived — `origin` its Lynx origin name, `flag` its
   * `__lynx_timing_flag` (`""` for none). The realm's next flush binds it.
   */
  export function openNativePipeline(origin: string, flag: string): void;
  /**
   * The CSS hot update of the bundle `entry` names, the card's when there is
   * none: the page decodes `bundle`, a whole bundle in base64, and changes the
   * view after the call has returned.
   */
  export function replaceStyleSheet(
    bundle: string,
    entry: string | undefined,
  ): void;
  /** The card's background thread, as functions of the host (`ts/shared/background-calls.ts`). */
  export function background(): import('../shared/background-calls.ts').BackgroundCalls;
  /**
   * The `NodeId` of the nested page (`page[part=page]`) the `frame` element
   * `frame` holds in its shadow root now, which belongs to the card rendered
   * under it until `resetFrame` frees it. Read-only. Throws for a node that is not a live frame, and for a frame
   * that sits more than eight frames deep.
   */
  export function framePage(frame: number): number;
  /**
   * Lets go of the card the `frame` element `frame` shows: frees its nested
   * page with its whole subtree, removes every sheet mounted on the frame's
   * shadow root, and builds a fresh nested page, which the next card's
   * `framePage` answers.
   */
  export function resetFrame(frame: number): void;
  /**
   * Retires the `ShadowRealm` child that calls it: the host frees it outside
   * every JavaScript call, whoever still refers to it, and its `dropElement`
   * does nothing from now on. Throws in the page realm, which cannot close
   * itself.
   */
  export function closeRealm(): void;
  export const listenerOpened: WebCoreWasmNative['listenerOpened'];
  export const listenerClosed: WebCoreWasmNative['listenerClosed'];
  export const listenerErrorStop: WebCoreWasmNative['listenerErrorStop'];
  export const timelineMilliseconds: WebCoreWasmNative['timelineMilliseconds'];
  export const dispatchEvent: WebCoreWasmNative['dispatchEvent'];
  export const switchExposure: WebCoreWasmNative['switchExposure'];
  export const createIntersectionObserver:
    WebCoreWasmNative['createIntersectionObserver'];
  export const observeIntersection: WebCoreWasmNative['observeIntersection'];
  export const dropIntersectionObserver:
    WebCoreWasmNative['dropIntersectionObserver'];
  export const setTimer: WebCoreWasmNative['setTimer'];
  export const clearTimer: WebCoreWasmNative['clearTimer'];
  export const initData: WebCoreWasmNative['initData'];
  export const globalProps: WebCoreWasmNative['globalProps'];
  export const nativeModuleEsmsBeforeEntry:
    WebCoreWasmNative['nativeModuleEsmsBeforeEntry'];
  /**
   * Fetches `url` the way an image is fetched and answers the id of a
   * `web-core-wasm:future` that settles when the fetch is over: fulfilled with
   * `undefined`, rejected with the host's reason. The realm ending under a
   * wait throws.
   *
   * `true` instead of an id means **already fetched by this view**: nothing
   * was requested and the outcome is known in this very job, which is what a
   * cached fetch looks like from here.
   *
   * Nothing about the bytes comes back and nothing is evaluated. What the
   * host made of them is its own — a fetched Lynx container's sections answer
   * the later loads `lynx.loadScript` and `__AdoptStyleSheet` make by URL.
   *
   * `lazyBundle` `true` names the fetch a lazy bundle load
   * (`lynx.fetchBundle`): while someone observes the view's `resource`
   * entries, one that makes a request is reported as a `resource.lazyBundle`
   * entry. A `<frame>`'s fetch of its card leaves it out, as native reports
   * no such entry for a frame's bundle.
   */
  export function fetchResource(
    url: string,
    lazyBundle?: boolean,
  ): number | true;
  /**
   * `url` resolved against the view's base URL by URL rules, in its WHATWG
   * serialization: what a fetch of `url` names, since the view's fetcher
   * resolves a URL it is handed against that same base. An absolute URL
   * answers itself; one that does not resolve throws. Requests nothing.
   *
   * `web-core-wasm:frame` resolves a frame's `src` once, so the card's sections
   * and its background thread all hang under the URL it fetched.
   */
  export function resolveUrl(url: string): string;
  /**
   * Loads the source at `url` and compiles it, before returning.
   *
   * Caching and the `module` object are none of its business: a relative
   * `url` is resolved by the host against the view's base URL by URL rules,
   * an absolute one is taken as it is, and it answers the compiled source. The
   * source text never becomes a value in this realm.
   *
   * `parameters` is the parameter list the wrapper of a CommonJS file is
   * compiled with, verbatim; a JSON file is parsed instead, an ES module is
   * linked and evaluated instead, and `parameters` is unread by both. Either
   * way the compile or parse is named by the URL the load answered from, so a
   * `SyntaxError` and every frame beneath it name the file, and a line in the
   * body is the line it sits on in it.
   *
   * An ES module is linked inline: every `import` in it, and in what it
   * imports, is loaded through this same member while it is being compiled,
   * before any body runs. Its evaluation runs no promise jobs, so a graph
   * that awaits at its top level throws, as does a module of a graph that is
   * still evaluating. A module this realm already has — from an `import`, or
   * from an earlier load — is answered from it and evaluated at most once.
   *
   * The call parks the job it runs in until the host answers: the engine
   * thread's tasks keep running, and no other job does — not this realm's
   * promise jobs, and not a realm sharing its thread. A load the host cannot
   * answer throws.
   */
  export function loadModuleSync(
    url: string,
    parameters: string,
  ): LoadedModuleSource;
  /**
   * Waits for the future `id` names, for at most `timeoutMs` milliseconds.
   *
   * True is the future having settled, and `takeFuture` is what reads what it
   * settled to. False is the deadline having passed, which cancels nothing:
   * the operation goes on and this future can be waited on or settled again.
   * A non-finite `timeoutMs` names no deadline at all, and a negative one has
   * already passed.
   *
   * The call parks the job it runs in: the engine thread's tasks keep
   * running, and no other job does — not this realm's promise jobs, and not a
   * realm sharing its thread. The realm ending under the wait throws, and so
   * does a future that is not pending — one already settled and untaken, or
   * one handed to `settleFuture`.
   */
  export function waitFuture(id: number, timeoutMs: number): boolean;
  /**
   * What the future `id` names settled to, removing it.
   *
   * A rejection throws the host's own reason. A future that has not settled —
   * one never waited to completion, or one already taken — throws too.
   */
  export function takeFuture(id: number): unknown;
  /**
   * Asks the host to settle the future `id` names asynchronously: it is
   * awaited on a task of the realm's owner, and delivered by a later call
   * into `web-core-wasm:future`. A future that is not pending throws.
   */
  export function settleFuture(id: number): void;
  /**
   * Takes the canvas entry `target` out of this realm's table and answers a
   * token for it, a number.
   */
  export function canvasDetach(target: number): number;
  /**
   * HTML's `transferControlToOffscreen()` on the element `nodeId`: a new
   * canvas entry bound to the element as its placeholder, answered as
   * `[id, width, height]` in a `Float64Array`'s bytes, or
   * `"InvalidStateError"` for an element whose control was transferred
   * before. Throws for an id that is not a live element.
   */
  export function canvasTransferControl(nodeId: number): ArrayBuffer | string;
}

/**
 * The TC39 `ShadowRealm`, a global of every realm this engine builds,
 * installed by the host rather than by ES2025: `web-core-wasm:frame` creates one per
 * card a `frame` loads. Only primitives and callables cross: an object
 * crossing either way is a `TypeError`, and a callable crosses as a wrapped
 * function of the other realm. A type only: the constructor is read off the
 * realm's `globalThis` (`ShadowRealmGlobal`), since a module of an engine
 * whose realms share one global reaches that global's names, not the realm's,
 * by bare name.
 */
interface ShadowRealm {
  /** Evaluates `sourceText` as a script in the child and answers its value. */
  evaluate(sourceText: string): unknown;
  /**
   * Imports `specifier` in the child and answers its export `bindingName`,
   * which must be a primitive or a callable.
   */
  importValue(specifier: string, bindingName: string): Promise<unknown>;
}

/** The realm's `globalThis`, as far as the `ShadowRealm` constructor goes. */
interface ShadowRealmGlobal {
  ShadowRealm: new() => ShadowRealm;
}

/** What one synchronous load answers with. */
interface LoadedModuleSource {
  /**
   * The URL the load answered from, which a redirect makes different from the
   * URL that was asked for. It is what the source was compiled under, the base
   * a nested `require` resolves against, and `__filename`.
   */
  readonly url: string;
  readonly kind: 'commonjs' | 'json' | 'module';
  /**
   * For `"commonjs"`, the wrapper function: one parameter per name in the
   * `parameters` list, and the file's own body. For `"json"`, the parsed
   * value. For `"module"`, the namespace object of the evaluated module.
   */
  readonly value: unknown;
}
