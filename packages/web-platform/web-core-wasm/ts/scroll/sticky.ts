// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// A `position: sticky` box among boxes placed absolutely, which the browser
// would not stick: an absolutely placed box has no normal position. So the
// box stands in a wrapper as large as its containing block, which is placed
// absolutely and lets pointers through, and is sticky in there. The browser
// moves it while it scrolls; no script runs and the engine hears nothing.
//
// The engine sends, whenever one of them changed, all four rectangles and
// lengths in px, both rectangles against the padding box of the element's
// box parent as every layout rectangle is:
//
//   box         the border box in its normal place, what `SetLayout` carries
//               for any box; the sticky shift is never in it
//   containing  the containing block (`visual/sticky.rs` `containing_block`,
//               which a grid area or a scroller's whole content can be)
//   insets      the used `top`, `right`, `bottom`, `left` against the
//               scrollport, `null` for `auto` (`StickyAxis::inset_start`,
//               `inset_end`)
//
// The box is held off its wrapper's edge by a margin, and a sticky box keeps
// its margins inside the containing block, so the margin must be on the side
// the box never moves to: the start, or the end where only the end inset is
// set. A box with both insets on an axis moves towards its end only.
//
// The wrapper takes the element's place among its siblings, and children go
// into the element as before. `releaseSticky` puts the element back; the
// caller writes its place again.

export interface StickyRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface StickyBox {
  box: StickyRect;
  containing: StickyRect;
  insets: {
    top: number | null;
    right: number | null;
    bottom: number | null;
    left: number | null;
  };
}

const WRAPPER_STYLE = 'position:absolute;display:flex;pointer-events:none;';
const STICKY_ATTRIBUTE = 'l-sticky';
const PLACED = [
  'position',
  'flex',
  'margin',
  'left',
  'top',
  'right',
  'bottom',
  'width',
  'height',
] as const;

const wrappers = new WeakMap<HTMLElement, HTMLElement>();

const px = (
  value: number | null,
): string => (value === null ? 'auto' : `${String(value)}px`);

/** What stands for `element` among its siblings: its wrapper, or itself. */
export function stickyWrapperOf(element: HTMLElement): HTMLElement {
  return wrappers.get(element) ?? element;
}

/** Makes `element` sticky. `box`'s size is its border box. */
export function placeSticky(
  element: HTMLElement,
  { box, containing, insets }: StickyBox,
): void {
  let wrapper = wrappers.get(element);
  if (wrapper === undefined) {
    wrapper = element.ownerDocument.createElement('div');
    wrapper.setAttribute(STICKY_ATTRIBUTE, '');
    wrappers.set(element, wrapper);
    element.replaceWith(wrapper);
    wrapper.append(element);
  }
  const fromRight = insets.right !== null && insets.left === null;
  const fromBottom = insets.bottom !== null && insets.top === null;
  wrapper.style.cssText = `${WRAPPER_STYLE}left:${px(containing.left)};top:${
    px(containing.top)
  };width:${px(containing.width)};height:${
    px(containing.height)
  };justify-content:${fromRight ? 'flex-end' : 'flex-start'};align-items:${
    fromBottom ? 'flex-end' : 'flex-start'
  }`;
  const left = box.left - containing.left;
  const top = box.top - containing.top;
  Object.assign(element.style, {
    position: 'sticky',
    flex: 'none',
    boxSizing: 'border-box',
    width: px(box.width),
    height: px(box.height),
    margin: [
      fromBottom ? 0 : top,
      fromRight ? containing.width - left - box.width : 0,
      fromBottom ? containing.height - top - box.height : 0,
      fromRight ? 0 : left,
    ].map(px).join(' '),
    top: px(insets.top),
    right: px(insets.right),
    bottom: px(insets.bottom),
    left: px(insets.left),
  });
  // Inherited from the wrapper, unless the engine sent the box a value.
  if (element.style.pointerEvents === '') element.style.pointerEvents = 'auto';
}

export function releaseSticky(element: HTMLElement): void {
  const wrapper = wrappers.get(element);
  if (wrapper === undefined) return;
  wrappers.delete(element);
  for (const name of PLACED) element.style.removeProperty(name);
  wrapper.replaceWith(element);
}
