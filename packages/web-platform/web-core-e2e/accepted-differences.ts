// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The screenshots on which web-core-wasm is allowed to differ from web-core,
// each with the owner's ruling it follows.
//
// For an image listed here the project `web-core-wasm` compares against an
// expected image of its own, in `tests/reactlynx.spec.ts-snapshots/web-core-wasm/`.
// Any other image is the one web-core draws in the project `chromium`.
//
// An image is added after somebody has read the card, compared the image with
// web-core's and found the ruling that makes the difference right. `judged` says
// what was compared. Many were also compared with the engine's own rendering: a
// screenshot of the same card at the same viewport, laid out by this engine and
// painted without Chrome in the system's sans-serif font, so images with text
// were compared with it by their characters and lines, not by their pixels.
//
// The ruling `pixels` is for an image that differs from web-core's in pixels
// only: the same elements, colours and text, and boxes at the same places
// within what fonts and the device-pixel grid give, with other glyph shapes, a
// line height that is rounded otherwise, an edge half a pixel away, or text in
// the page's font where web-core has a system font the engine cannot see. That
// font also has its own widths and line height, so a line may break elsewhere
// and what is below may move; `judged` then says so and gives the offset. It is
// not for an element that is missing or extra, a place or size that rounding
// does not explain, another line break in a font both sides have, another
// colour, a cut or a marker no other ruling covers, or another value or event.
// Such an image stays web-core's and its test fails.
//
// The expected images are Linux's. To write one after such a judgement, run on
// Linux
// `playwright test --project=web-core-wasm --update-snapshots -g '<test>$'`
// and keep only what it wrote below `web-core-wasm/`: another image of the same
// test is web-core's.

import type { TestInfo } from '@playwright/test';

// The rules are in `docs/lynx-view-compat.md` of `web-core-wasm`, "The runtime's
// differences", where a ruling names no other place.
const RULINGS = {
  gravity:
    'linear-gravity, linear-cross-gravity and linear-layout-gravity are deprecated and have no effect ("Deprecated linear properties"; owner, 2026-12-22)',
  startEnd:
    'justify-content: start and end follow the writing mode in a flex container, as css-align-3 says ("justify-content"; owner, 2026-12-22)',
  clamp:
    'text-maxline clamps the wrapped paragraph, and a cut by text-maxline or text-maxlength has a marker only under text-overflow: ellipsis ("Text that is cut"; owner, 2026-12-22)',
  textareaBox:
    'an x-textarea is border-box, the default box-sizing of every Lynx element, where web-elements\' x-textarea.css leaves its inner <textarea> at the browser\'s content-box; this runtime\'s is kept ("Text fields"; owner, 2026-12-23)',
  carry:
    'the items of x-swiper mode="carry" scale with linear timing, in proportion to the distance as in native Lynx, where web-elements\' x-swiper.css sets no timing function and so has ease; this runtime\'s is kept ("x-swiper"; owner, 2026-12-23)',
  circularCoverflow:
    'the current item of a circular x-swiper with mode="coverflow" rests at the centre, where web-elements rests off centre: a new current scrolls the item\'s start edge to the swiper\'s, a circular swiper has no scroll snapping, and only some items are centred again; this runtime\'s is kept ("x-swiper"; owner, 2026-12-23)',
  selectIndex:
    'an x-viewpager-ng turns to the page its select-index names whenever the attribute changes, as native Lynx on Android does, where web-elements reads it once, when the element is connected; this runtime\'s is kept ("x-viewpager-ng"; owner, 2026-12-23)',
  pixels:
    'pixel-level alignment with web-core is not required, behaviour alignment is enough ("不需要像素级对齐，做到行为对齐就行了", owner, 2026-12-22)',
  scrolling:
    'the engine takes over the gestures, the inertia and the snapping of every scroll, and behaviour is to match, not pixels ("Scrolling"; owner, 2026-12-28)',
  looseLine:
    'a text the browser sets by itself (`docs/ui-ops.md`, "The loose form") may have its lines one pixel from web-core\'s, because Chrome puts the baseline of a line on a whole pixel where the engine keeps the fraction ("偏移接受", owner, 2026-12-25)',
  looseSelection:
    'the highlight of a selection over a wrap of such a text ends at the last character, because Chrome widens it at a wrap of the page\'s own text and not before generated content, which breaks the lines here ("The highlight of a selection"; "选区截图接受", owner, 2026-12-25)',
} as const;

export interface AcceptedDifference {
  /** The image's path below the snapshot directory, as the test names it. */
  image: string;
  ruling: keyof typeof RULINGS;
  judged: string;
}

const DOTS =
  'The items, their colours, order and places are equal. Only the rims of the indicator dots differ, by at most 1px: web-core has one element per dot, the component draws the dots as gradient layers of one box.';
const CIRCULAR =
  'The items, their colours, order and widths and the black seams between them, 10px in both, are equal, and there is no gap or overlap. web-core centres the current item from whole-pixel offsets and rests up to 1px off the centre, this runtime at most 0.5px, so';
const DOT_LAYERS =
  'the rims of the indicator dots, one element per dot in web-core and gradient layers of one box here, differ by at most 1px';

const COVERFLOW =
  'The items, their colours and order are equal, and so are the current item and the current dot.';
const SMALL_OFFSET =
  'so the seams are at most 1px away, and the edges of the two turned items with them';
const TEXTAREA =
  'A field with height: 30px and a 1px border is 30px high, where web-core\'s is 32px, so the second field is 2px higher than in web-core\'s image, the third 4px, and so on. The boxes are at the same places as in the engine\'s own rendering, and';

const SAME_AS_ENGINE = 'Equal to the engine\'s own rendering in every pixel.';

export const ACCEPTED_DIFFERENCES: readonly AcceptedDifference[] = [
  {
    image:
      'basic-linear-row-container-main-axis-graverty-right-left-with-direction-rtl/index/index.png',
    ruling: 'gravity',
    judged: `${SAME_AS_ENGINE} Every row packs its items at its own start.`,
  },
  {
    image:
      'basic-linear-row-container-main-axis-graverty-start-end-with-direction-rtl/index/index.png',
    ruling: 'gravity',
    judged: `${SAME_AS_ENGINE} Every row packs its items at its own start.`,
  },
  {
    image:
      'basic-linear-column-container-main-axis-graverty-top-bottom-with-direction-rtl/index/index.png',
    ruling: 'gravity',
    judged: `${SAME_AS_ENGINE} Every column packs its items at its own start.`,
  },
  {
    image:
      'basic-linear-column-container-main-axis-graverty-start-end-with-direction-rtl/index/index.png',
    ruling: 'gravity',
    judged: `${SAME_AS_ENGINE} Every column packs its items at its own start.`,
  },
  {
    image:
      'basic-linear-row-container-main-axis-graverty-center/index/index.png',
    ruling: 'gravity',
    judged:
      `${SAME_AS_ENGINE} The rows pack at their start instead of the centre.`,
  },
  {
    image:
      'basic-linear-column-container-main-axis-graverty-center/index/index.png',
    ruling: 'gravity',
    judged:
      `${SAME_AS_ENGINE} The columns pack at their start instead of the centre.`,
  },
  {
    image: 'basic-linear-graverty-space-between/index/index.png',
    ruling: 'gravity',
    judged: `${SAME_AS_ENGINE} The items touch, with no space between them.`,
  },
  {
    image: 'basic-linear-row-cross-gravity/index/index.png',
    ruling: 'gravity',
    judged: `${SAME_AS_ENGINE} The 50px items stay at the cross start.`,
  },
  {
    image: 'basic-linear-column-cross-gravity/index/index.png',
    ruling: 'gravity',
    judged: `${SAME_AS_ENGINE} The 50px items stay at the cross start.`,
  },
  {
    image: 'basic-linear-column-container-items-layout-gravity/index/index.png',
    ruling: 'gravity',
    judged: `${SAME_AS_ENGINE} The 40px items stay at the cross start.`,
  },
  {
    image: 'basic-linear-row-container-items-layout-gravity/index/index.png',
    ruling: 'gravity',
    judged: `${SAME_AS_ENGINE} The 40px items stay at the cross start.`,
  },
  {
    image:
      'basic-flex-column-container-main-axis-justify-content-start-end-with-direction-rtl/index/index.png',
    ruling: 'startEnd',
    judged:
      `${SAME_AS_ENGINE} Only the reversed containers differ from web-core.`,
  },
  {
    image:
      'basic-flex-row-container-main-axis-justify-content-start-end-with-direction-rtl/index/index.png',
    ruling: 'startEnd',
    judged:
      `${SAME_AS_ENGINE} Only the reversed containers differ from web-core.`,
  },
  {
    image: 'text/maxline/index.png',
    ruling: 'clamp',
    judged:
      'The same words on every line as in the engine\'s own rendering: line one ends after "that", line two of the second text after "setting", and neither has a marker. The unclamped text has web-core\'s words on every line; its last three lines are 1px lower.',
  },
  {
    image: 'text/maxline-with-setData/index/index.png',
    ruling: 'clamp',
    judged:
      'The card sets text-maxlength="5" and no text-overflow: "12345" with no marker, centred, as in the engine\'s own rendering.',
  },
  {
    image: 'text/nest-text/index.png',
    ruling: 'clamp',
    judged:
      'The same characters as in the engine\'s own rendering: the line ends after "and", the last break before the word that does not fit, with no marker. The bold is Chrome\'s own on both pages, and "I am bold" with the first letters after it equals web-core\'s in every pixel; the marker is the one difference.',
  },
  {
    image: 'text/maxlength/index.png',
    ruling: 'clamp',
    judged:
      'The card sets text-maxlength and no text-overflow: the same characters are left as in web-core\'s image, on the same lines, with no marker. Also `pixels`: the heights of the lines are fractions here, so a line is up to 2px lower.',
  },
  {
    image: 'text/tail-color-convert/index.png',
    ruling: 'clamp',
    judged:
      'The card sets text-maxlength and no text-overflow: the same characters in the same colours as in web-core\'s image, with no marker. Also `pixels`: the third line is 1px lower.',
  },
  {
    image: 'text/word-break/index.png',
    ruling: 'pixels',
    judged:
      'The heights of the lines are fractions here, so a line is up to 3px lower. The words and the line breaks are equal.',
  },
  {
    image: 'text/baseline/index.png',
    ruling: 'pixels',
    judged:
      'One digit is drawn less than a pixel to the left. Everything else is equal in every pixel.',
  },
  {
    image: 'text/nest-view/index.png',
    ruling: 'pixels',
    judged:
      'The text in the box is 21.09px high where web-core rounds it to 21px, so the bottom edge of the box is 1px lower. All text is at the same place.',
  },
  {
    image: 'text/linear-gradient-color/index.png',
    ruling: 'pixels',
    judged:
      'The lines are 39.84px high where web-core rounds them to 39px: the second is 1px lower and the third 2px. The gradients are the same.',
  },
  {
    image:
      'x-viewpager-ng/basic-element-x-viewpager-ng-exposure/exposure-1.png',
    ruling: 'pixels',
    judged:
      'Five lines of 21.09px above the pager, which web-core rounds to 21px: the pager is 1px lower. The same tab is shown and the same items are exposed.',
  },
  {
    image:
      'x-viewpager-ng/basic-element-x-viewpager-ng-exposure/exposure-2.png',
    ruling: 'pixels',
    judged:
      'Five lines of 21.09px above the pager, which web-core rounds to 21px: the pager is 1px lower. The same tab is shown and the same items are exposed.',
  },
  {
    image: 'x-overlay-ng/playground-test-1/click-button-1.png',
    ruling: 'gravity',
    judged:
      'The card centres the dialog in its container and the text in the dialog with linear-gravity and linear-cross-gravity. Without them the dialog starts at the container\'s top edge, 150px lower, so its bottom is outside the image, and the text is at the dialog\'s top left corner, where the overlay\'s edge cuts it. The page behind is as in click-overlay-out-of-content-to-trigger-bottom-button.',
  },
  {
    image:
      'x-overlay-ng/playground-test-1/click-overlay-content-do-not-through.png',
    ruling: 'gravity',
    judged:
      'The card centres the dialog in its container and the text in the dialog with linear-gravity and linear-cross-gravity. Without them the dialog starts at the container\'s top edge, 150px lower, so its bottom is outside the image, and the text is at the dialog\'s top left corner, where the overlay\'s edge cuts it. The page behind is as in click-overlay-out-of-content-to-trigger-bottom-button.',
  },
  {
    image:
      'x-overlay-ng/playground-test-1/click-overlay-out-of-content-to-trigger-bottom-button.png',
    ruling: 'pixels',
    judged:
      'The heights of the lines are fractions here and whole pixels in web-core, so the title is 1px higher and the text of the second button 1px lower. The words, the line breaks and the boxes above it are equal.',
  },
  {
    image: 'x-overlay-ng/playground-test-2/click-close-button-in-overlay.png',
    ruling: 'pixels',
    judged:
      'The title is 1px higher, because the heights of the lines are fractions here. The words are equal.',
  },
  {
    image:
      'x-overlay-ng/playground-test-4-has-backdrop/click-close-button-to-close-overlay.png',
    ruling: 'pixels',
    judged:
      'The two Han characters after "toast" are less than 1px away: 204 pixels at their edges, the largest channel difference 71.',
  },
  {
    image: 'x-overlay-ng/counter-test2-could-show-all/could-close-all-4.png',
    ruling: 'pixels',
    judged:
      'The button starts 1px lower, below the line of Han text, as in could-open-all-4: 14 pixels, one row of the 15px wide image.',
  },
  {
    image: 'x-overlay-ng/counter-test2-could-show-all/could-open-all-4.png',
    ruling: 'pixels',
    judged:
      'The line of Han text and the button below it are 1px lower, because the heights of the lines above are fractions here. The boxes are equal.',
  },
  {
    image: 'x-swiper/page-margin-1/index.png',
    ruling: 'pixels',
    judged:
      `${DOTS} 860 pixels of the five rows of dots, the largest channel difference 93; and 60 on the edges of the two items turned in perspective, by 1 of 255 except one pixel at a slanted edge that is filled or not (255).`,
  },
  {
    image: 'x-swiper/current-1/index.png',
    ruling: 'pixels',
    judged:
      `${DOTS} 326 pixels in the two rows of dots, the largest channel difference 255.`,
  },
  {
    image: 'x-swiper/current-3/index.png',
    ruling: 'pixels',
    judged:
      `${DOTS} 322 pixels in the two rows of dots, the largest channel difference 255.`,
  },
  {
    image: 'x-swiper/current-4/index.png',
    ruling: 'pixels',
    judged:
      `${DOTS} 322 pixels in the two rows of dots, the largest channel difference 255.`,
  },
  {
    image: 'x-swiper/scroll-to/2.png',
    ruling: 'pixels',
    judged:
      `${DOTS} 326 pixels in the two rows of dots, the largest channel difference 255.`,
  },
  {
    image: 'x-swiper/dynamic-status-1/index.png',
    ruling: 'pixels',
    judged:
      `${DOTS} The text is equal. 328 pixels in the two rows of dots, the largest channel difference 231: at its rim the white current dot lets a little of the red dot in the layer below it through.`,
  },
  {
    image: 'x-swiper/vertical/current-1/index.png',
    ruling: 'pixels',
    judged:
      `${DOTS} 796 pixels in the five columns of dots, the largest channel difference 255; and 710 on the edges of the two items turned in perspective, the largest 17.`,
  },
  {
    image: 'x-swiper/mode-coverflow-last-child/index.png',
    ruling: 'pixels',
    judged:
      `${DOTS} 169 pixels in the row of dots, the largest channel difference 211; and 44 on the edges of the item turned in perspective, by 1 of 255 except one pixel at a slanted edge that is filled or not (255).`,
  },
  {
    image: 'x-swiper/circular/carousel/index.png',
    ruling: 'pixels',
    judged:
      `${CIRCULAR} the seam is 1px to the left of web-core's: columns x=309 and x=319, 280 pixels, by up to 255. Also ${DOT_LAYERS}: 173 pixels, the largest channel difference 205.`,
  },
  {
    image: 'x-swiper/circular/carousel/index-1.png',
    ruling: 'pixels',
    judged:
      `${CIRCULAR} the seam is 1px to the right of web-core's: columns x=309 and x=319, 280 pixels, by up to 255. Also ${DOT_LAYERS}: 172 pixels, the largest channel difference 93.`,
  },
  {
    image: 'x-swiper/circular/carousel/index-3.png',
    ruling: 'pixels',
    judged:
      `${CIRCULAR} the seam is 1px to the right of web-core's: columns x=309 and x=319, 280 pixels, by up to 255. Also ${DOT_LAYERS}: 169 pixels, the largest channel difference 211.`,
  },
  {
    image: 'x-swiper/circular/carousel/index-0.png',
    ruling: 'pixels',
    judged:
      `${CIRCULAR} the seam is 1px to the left of web-core's: columns x=309 and x=319, 280 pixels, by up to 255. Also ${DOT_LAYERS}: 173 pixels, the largest channel difference 205.`,
  },
  {
    image: 'x-swiper/circular/flat-coverflow/index-1.png',
    ruling: 'pixels',
    judged:
      `${CIRCULAR} the right seam is 1px to the right of web-core's: columns x=309 and x=319, 280 pixels, by up to 255. Also ${DOT_LAYERS}: 172 pixels, the largest channel difference 93.`,
  },
  {
    image: 'x-swiper/circular/flat-coverflow/index-2.png',
    ruling: 'pixels',
    judged:
      `${CIRCULAR} both seams are 1px to the right of web-core's: columns x=73, 83, 308 and 318, 560 pixels, by up to 255. Also ${DOT_LAYERS}: 172 pixels, the largest channel difference 112.`,
  },
  {
    image: 'x-swiper/circular/flat-coverflow/index-3.png',
    ruling: 'pixels',
    judged:
      `${CIRCULAR} the right seam is 1px to the right of web-core's: columns x=308 and x=318, 280 pixels, by up to 255. Also ${DOT_LAYERS}: 169 pixels, the largest channel difference 211.`,
  },
  {
    image: 'x-textarea/maxlength/default/index.png',
    ruling: 'textareaBox',
    judged: `${TEXTAREA} the values shown are the same as in web-core's image.`,
  },
  {
    image: 'x-textarea/maxlength/dynamic/index.png',
    ruling: 'textareaBox',
    judged: `${TEXTAREA} the values shown are the same as in web-core's image.`,
  },
  {
    image: 'x-textarea/placeholder-font-size/font-size/index.png',
    ruling: 'textareaBox',
    judged:
      `${TEXTAREA} the placeholders have the same sizes and colour as in web-core's image. The 30px one is cut at the lower border in both, 2px earlier here.`,
  },
  {
    image: 'x-swiper/mode-carry-inter-state/index.png',
    ruling: 'carry',
    judged:
      'A held drag of 250px along the 393px swiper, of which the engine takes its 8px of slop off, so 242px. The items have the scales that linear timing gives there, where web-core has those of ease at 235px. The colours and the order are equal.',
  },
  {
    image: 'x-refresh-view/demo/pull-down/index.png',
    ruling: 'scrolling',
    judged:
      'A held drag of 100px. The engine takes 8px of slop off the drag, Chrome 15px, so the header and everything below it are 7px lower. Nothing else differs.',
  },
  {
    image: 'x-refresh-view/demo/pull-up/index.png',
    ruling: 'scrolling',
    judged:
      'A held drag of 200px. By the slop of pull-down everything is 7px higher, and by the ruling looseLine each of the two "item-" lines is 1px higher still. Nothing else differs.',
  },
  {
    image: 'x-swiper/circular/coverflow/index.png',
    ruling: 'circularCoverflow',
    judged:
      `${COVERFLOW} web-core rests 0.8px off the centre and this runtime 0.4px, ${SMALL_OFFSET}: 433 pixels with the rims of the dots.`,
  },
  {
    image: 'x-swiper/circular/coverflow/index-1.png',
    ruling: 'circularCoverflow',
    judged:
      `${COVERFLOW} web-core rests 79px off the centre: the green item starts at the swiper's left edge, turned, and the red one is not visible. Here it is centred and flat, between the red and the blue one, as in the engine's own rendering.`,
  },
  {
    image: 'x-swiper/circular/coverflow/index-2.png',
    ruling: 'circularCoverflow',
    judged:
      `${COVERFLOW} web-core rests 1px off the centre and this runtime less than 0.1px, ${SMALL_OFFSET}: 1302 pixels with the rims of the dots.`,
  },
  {
    image: 'x-swiper/circular/coverflow/index-3.png',
    ruling: 'circularCoverflow',
    judged:
      `${COVERFLOW} web-core rests 1px off the centre and this runtime 0.2px, ${SMALL_OFFSET}: 817 pixels with the rims of the dots.`,
  },
  {
    image: 'x-swiper/circular/coverflow/index-0.png',
    ruling: 'circularCoverflow',
    judged:
      `${COVERFLOW} web-core rests 0.8px off the centre and this runtime 0.4px, ${SMALL_OFFSET}: 446 pixels with the rims of the dots.`,
  },
  {
    image:
      'x-viewpager-ng/basic-element-x-viewpager-ng-select-index/select-index-change.png',
    ruling: 'selectIndex',
    judged:
      'The card has four pages, red, green, blue and yellow, and select-index={1}; the test then sets it to 3. web-core\'s image shows the green page, index 1, still; here the yellow one, index 3, is shown. The 383px by 140px inside of the page differs, 53620 pixels; its border, its place and size and all else are equal in every pixel. The engine\'s own rendering is of the card before the change: the green page, at the same place and size.',
  },
  ...[['initial', '4'], ['updated', '3']].map((
    [state, line],
  ): AcceptedDifference => ({
    image: `text/basic-element-text-dynamic-text-style-update/${state}.png`,
    ruling: 'looseLine',
    judged:
      `The line "text-grp-${line}", the only one of 32px, is exactly 1px higher than web-core's. The rest is the same.`,
  })),
  {
    image: 'text/text-selection/text-selection-true-boolean-flatten-false.png',
    ruling: 'looseSelection',
    judged:
      'The highlight of the selection ends at the last character of each of the three wrapped lines, where web-core\'s is 4px wider: three strips of 4px by 21px, 252 pixels. The rest is the same, and so are the selection and the selected text.',
  },
  ...['pull-down-loaded', 'pull-up-loaded'].map((
    state,
  ): AcceptedDifference => ({
    image: `x-refresh-view/demo/${state}/index.png`,
    ruling: 'looseLine',
    judged:
      'Each "item-" line, two of them in pull-down-loaded and four in pull-up-loaded, is exactly 1px higher than web-core\'s. The rest is the same.',
  })),
  ...['false', 'default'].flatMap((setting) =>
    ['initial', 'updated'].map((state): AcceptedDifference => ({
      image: `config-css-inheritance-${setting}/${state}/index.png`,
      ruling: 'pixels',
      judged:
        'The text of family cursive is in the page\'s font where web-core has the system\'s, and the line whose element is of family fantasy is not raised by that font. The lines are lower by that, so what is below is up to 9px higher. The words, their order, colours, decorations and shadows are the same. After the click the underline of the first three texts is transparent in both: only its shadow shows, about 1px lower here in the third. By the ruling looseLine the line "Explicit solid color" is 1px higher than the engine places it, and before the click the gap in the underline of "Wrapped text" around the first "p" ends 1px earlier.',
    }))
  ),
  ...['initial', 'updated'].map((state): AcceptedDifference => ({
    image: `config-css-inheritance-true/${state}/index.png`,
    ruling: 'pixels',
    judged:
      'The texts of family monospace, fantasy and cursive are in the page\'s font where web-core has the system\'s, so their words are narrower or wider and one line of text stands a few pixels lower. The words, their order, alignment, colours, gradients, decorations and shadows are the same. By the ruling looseLine the line "Explicit solid color" is 1px higher than the engine places it, and before the click the gap in the underline of "Wrapped text" around the first "p" ends 1px earlier.',
  })),
];

const accepted = new Set(ACCEPTED_DIFFERENCES.map(({ image }) => image));

/** Whether the test runs in the `web-core-wasm` project. */
export const isWebCoreWasm = (info: TestInfo): boolean =>
  info.project.name === 'web-core-wasm';

/** The snapshot path of the image `parts` name, for the project running. */
export const expectedImage = (parts: string[], info: TestInfo): string[] => {
  return isWebCoreWasm(info)
      && accepted.has(parts.filter((part) => part !== '').join('/'))
    ? ['web-core-wasm', ...parts]
    : parts;
};
