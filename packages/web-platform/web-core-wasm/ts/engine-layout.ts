// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The sheet of a view's shadow root: what makes a plain element a box the
// engine placed, and the rules of the text layer `SetText` draws.
// The engine has already laid every box out, so an element is absolutely
// positioned at the border box `SetLayout` gives it, relative to its platform
// parent's padding box. The inline style carries geometry and `SetStyle`'s
// values; the rest is here (`docs/ui-ops.md`, "The sheet").
//
// One rule under `*` gives every element the base value of each forwarded
// property that inherits (`src/engine/style.rs`), so an element inherits none
// from the box above it and an equal value costs no op. A property that does
// not inherit has its initial value in a plain element already; the elements
// the browser has rules for (a picture, a control, a video) are given theirs
// below, and `web-core-e2e/tests/web-core-wasm/applier.spec.ts` compares all of
// them with the engine.
// `user-select` alone has a base by kind, for the engine's `auto`: `none`, as a
// native view is not selectable and a press that moves over boxes must leave no
// selection, which a later press would drag, ending its pointer events; `text`
// on a text host (`l-host`), where `auto` would take the `none` of the box
// above. No scroller shows a scrollbar, as in web-core, and none anchors by
// itself: the engine corrects the offset by a command (`ts/scroll/ops.ts`). `*` must
// not hold `display`, `contain`, `width` or `height`: it also matches a nested
// `LynxViewElement`, whose own sheet it wins over. The page root and the layer of
// the overlays are the containing blocks of fixed boxes and end the inheritance
// of text properties from the page around the view, which would change the
// glyphs of the runs. `font-family` passes, for the view of a `<frame>`.
// `[l-contained]` makes a box with children a boundary of the browser's layout
// and a stacking context, where the engine allows it (`LAYOUT_CONTAINED`). It is
// no inline declaration: a card's own `contain` is forwarded as one and must
// win. A control inherits nothing for its text: the
// engine states every text property on it, and the rest is reset here. It lies
// over the whole field, and what the engine says of the editing host that would
// stop typing or scrolling loses to this sheet. Text: the layer covers the
// host's padding box, so that a test locator finds a visible element with the
// whole text. Its lines are the items of one flex row, aligned on their
// baselines with a strut, the layer's `::before`, `STRUT_HEIGHT` tall, so every
// baseline lands `STRUT_HEIGHT` below the layer's top whatever ascent the font
// reports (up to a 256 px font), and the line's `top` moves it from there. The
// strut is moved up by its height, where it adds no overflow. A line of one run
// is the run itself (`l-run`), one of several an element (`l-line`). A run's
// width and line height (at most `STRUT_HEIGHT`) are the engine's: longer text
// overflows its run and moves no other. An inline element (`l-inline`) is a row
// inside its line, as tall as its fonts' content area. It inherits from the
// host, as the layer, the lines and the runs do. A loose text (`l-loose`) has
// none of these: the browser sets its characters. An `l-break` is where the
// engine broke a line, with a generated line feed, which adds no character to
// the card's. It, or an `l-hang` where the source has the line feed, holds at
// no width the spaces the alignment must not count.

export const ENGINE_ROOT_ATTRIBUTE = 'l-root';
export const TOP_LAYER_ATTRIBUTE = 'l-top';
export const CONTAINED_ATTRIBUTE = 'l-contained';
export const TEXT_HOST_ATTRIBUTE = 'l-host';
export const TEXT_LAYER_ATTRIBUTE = 'l-text';
export const TEXT_LINE_ATTRIBUTE = 'l-line';
export const TEXT_RUN_ATTRIBUTE = 'l-run';
export const TEXT_INLINE_ATTRIBUTE = 'l-inline';
export const LOOSE_TEXT_ATTRIBUTE = 'l-loose';
export const LINE_BREAK_ATTRIBUTE = 'l-break';
export const LINE_HANG_ATTRIBUTE = 'l-hang';
export const SCROLL_EXTENT_ATTRIBUTE = 'l-extent';
/** The axes the scroll machine takes input for at an element or above it (`scroll/scrollers.ts`). */
export const SCROLLS_ATTRIBUTE = 'l-scrolls';
export const STRUT_HEIGHT = 1024;

export const engineLayoutCss: string = `
* {
  position: absolute;
  box-sizing: border-box;
  border-width: 0;
  border-style: solid;
  visibility: visible;
  pointer-events: auto;
  -webkit-user-select: none;
  user-select: none;
  cursor: auto;
  image-rendering: auto;
  paint-order: normal;
  scrollbar-width: none;
  overflow-anchor: none;
}
[l-root] {
  position: relative;
  contain: layout;
}
[l-top] {
  inset: 0;
  contain: layout;
  overflow: clip;
  pointer-events: none;
}
[l-contained] {
  contain: size layout;
}
[l-root],
[l-top] {
  color: initial;
  font: initial;
  font-family: inherit;
  font-synthesis: initial;
  letter-spacing: initial;
  word-spacing: initial;
  direction: initial;
  writing-mode: initial;
  tab-size: initial;
  text-align: initial;
  text-align-last: initial;
  text-emphasis: initial;
  text-indent: initial;
  text-rendering: initial;
  text-shadow: initial;
  text-transform: initial;
  white-space: initial;
  -webkit-text-fill-color: initial;
  -webkit-text-stroke: initial;
}
video {
  overflow: visible;
  overflow-clip-margin: 0px;
}
img,
iframe {
  overflow: clip !important;
  overflow-clip-margin: content-box !important;
}
video {
  object-fit: fill;
}
input,
textarea {
  appearance: none;
  margin: 0;
  padding: 0;
  outline: none;
  border-radius: 0;
  border-color: transparent !important;
  background: transparent;
  resize: none;
  overflow: auto !important;
  caret-color: auto;
  -webkit-user-select: text !important;
  user-select: text !important;
  -webkit-text-fill-color: currentcolor;
  word-spacing: normal;
  text-indent: 0;
  text-shadow: none;
  text-transform: none;
}
input::placeholder,
textarea::placeholder {
  opacity: 1;
  color: var(--l-placeholder-color, grey);
  font-family: var(--l-placeholder-font-family, inherit);
  font-size: var(--l-placeholder-font-size, inherit);
  font-weight: var(--l-placeholder-font-weight, inherit);
}
[l-scrolls='x'],
[l-scrolls='x'] * {
  touch-action: pan-y pinch-zoom;
}
[l-scrolls='y'],
[l-scrolls='y'] * {
  touch-action: pan-x pinch-zoom;
}
[l-scrolls='xy'],
[l-scrolls='xy'] * {
  touch-action: pinch-zoom;
}
textarea {
  touch-action: pan-x pan-y pinch-zoom !important;
  overscroll-behavior: contain !important;
}
[l-extent] {
  left: 0;
  top: 0;
  visibility: hidden;
  pointer-events: none;
}
[l-host] {
  -webkit-user-select: text;
  user-select: text;
}
[l-text],
[l-line],
[l-inline],
[l-run],
[l-break],
[l-hang] {
  visibility: inherit;
  pointer-events: inherit;
  -webkit-user-select: inherit;
  user-select: inherit;
  cursor: inherit;
  paint-order: inherit;
}
[l-text] {
  display: flex;
  align-items: baseline;
  inset: 0;
}
[l-loose] {
  white-space: pre;
  text-spacing-trim: space-all;
}
[l-break],
[l-hang] {
  position: static;
  font-size: 0;
  line-height: 0;
  letter-spacing: 0;
  word-spacing: 0;
}
[l-break]::after {
  content: '\\A';
}
[l-text]::before {
  content: '';
  position: relative;
  top: -${String(STRUT_HEIGHT)}px;
  height: ${String(STRUT_HEIGHT)}px;
  pointer-events: none;
}
[l-line],
[l-inline] {
  display: flex;
  flex: none;
  align-items: baseline;
}
[l-line] {
  position: relative;
}
[l-inline] {
  position: static;
}
[l-run] {
  position: relative;
  display: block;
  flex: none;
  pointer-events: auto;
  white-space: pre;
  text-spacing-trim: space-all;
}
[l-text] > [l-run],
[l-line] > [l-run] {
  pointer-events: inherit;
}
`;

let shared: CSSStyleSheet | undefined;

/**
 * One constructed sheet of `engineLayoutCss`, shared by every container of
 * this document: add it to the container's `adoptedStyleSheets`.
 */
export function engineLayoutSheet(): CSSStyleSheet {
  if (shared === undefined) {
    shared = new CSSStyleSheet();
    shared.replaceSync(engineLayoutCss);
  }
  return shared;
}
