# Lynx Style Reference

Use this reference when writing or reviewing Vanilla Lynx styles. Treat the rules below as a strict authoring surface, not as a catalog of everything the Lynx parser may accept: an unknown property can make decoding fail rather than merely dropping the declaration.

## Runtime Style Application

- Apply classes with `__SetClasses()` or `__AddClass()`. Reserve `__SetInlineStyles()` for runtime-computed values; browser DOM and CSSOM style APIs are unavailable.
- Encode state, hierarchy, and item position in explicit class names so styles never depend on structural selectors.
- When targeting Lynx 3.5 or newer, use `pointer-events: none` for a passive overlay and `pointer-events: auto` to restore hit testing.
- When targeting older Lynx versions without CSS `pointer-events` support, set `__SetAttribute(node, "user-interaction-enabled", false)` on the Element PAPI node instead. `user-interaction-enabled` is an Element attribute with a boolean value, never a CSS property.

## Strict Authoring Rules

- Use only syntax supported by Lynx. If support is uncertain, omit it.
- Put all visible text in `text` nodes. Set `color` directly on the `text` node because a parent view may not pass it down.
- Use simple class selectors only. Do not use pseudo-classes, pseudo-elements, descendant, child, or sibling selectors, or broad tag selectors. Any occurrence of selectors such as `:first-child`, `:last-child`, `:nth-child()`, `:nth-of-type()`, `::before`, or `::after` is invalid output even if the CSS parser accepts it. Use explicit classes for state or item position and real Element PAPI nodes for generated content.
- Do not rely on browser assumptions: there is no DOM, CSSOM, HTML default semantics, Web block flow, body behavior, or margin collapsing.
- Do not use `@media`, `@supports`, `@layer`, `@keyframes`, CSS variables, vendor-prefixed properties, or invented properties.
- Do not use `z-index`.
- On container elements that lay out child nodes, choose `display: linear` or `display: flex` explicitly. With flex, set `flex-direction: column` for a vertical stack or `flex-direction: row` for a horizontal row. Leaf `<text>` and `<image>` nodes do not need `display: flex`. Inline flow is unavailable.
- Flex items default to `flex-shrink: 1`. Set `flex-shrink: 0` explicitly on fixed-size icons, badges, or buttons inside flex containers so they are not compressed.
- Treat the default box model as `border-box`; set `box-sizing` explicitly when exact parity matters.
- The default `position` is `relative`. Do not use `position: static`.
- Set `white-space: normal` to allow wrapping or `white-space: nowrap` to keep text on one line.
- Do not use `text-transform`; output the final text casing directly.
- For single-line ellipsis, use `white-space: nowrap; overflow: hidden; text-overflow: ellipsis`. For multi-line clamping, set the `text-maxline` attribute on `<text>` (for example `<text text-maxline="2">`) with `text-overflow: ellipsis`; never emit CSS `lines` or `-webkit-line-clamp`.

## Web Margin Collapse Migration — High Priority

Web can collapse adjacent vertical margins instead of adding them. Lynx never collapses margins, so copied Web margins can add together and cause offset errors.

For normal-flow spacing, prefer a container `gap`, margin on only one side of adjacent siblings, or parent padding. Use `position: relative` with `left` or `top` only for an intentional visual offset: it does not reserve space at the rendered position and can overlap nearby content.

## Runtime Transform Geometry

A node whose `transform` changes after the initial render must already have a non-zero layout box and an initial transform before the first flush. Animate the visible box or a non-zero stage rather than a zero-size positioning wrapper. Keep gesture calculations in the same responsive coordinate space as the rendered target; do not combine a percentage-positioned visual center with coordinates hard-coded for one device size.

## CSS Property Allowlist

Emit only the properties below. This allowlist is an upper bound: a listed property does not make every value or shorthand combination valid, so omit any syntax whose Lynx support is uncertain.

```text
display, position, top, right, bottom, left,
width, height, min-width, min-height, max-width, max-height,
box-sizing, overflow, visibility, opacity, pointer-events,
flex, flex-grow, flex-shrink, flex-basis, flex-direction, flex-wrap,
align-items, align-self, align-content, justify-content, gap,
margin, margin-top, margin-right, margin-bottom, margin-left,
padding, padding-top, padding-right, padding-bottom, padding-left,
background, background-color, background-image, background-position,
background-size, background-repeat,
border, border-width, border-style, border-color,
border-top, border-right, border-bottom, border-left,
border-radius, border-top-left-radius, border-top-right-radius,
border-bottom-left-radius, border-bottom-right-radius,
box-shadow, color, font-family, font-size, font-weight, font-style,
line-height, letter-spacing, text-align, text-overflow, text-decoration,
text-shadow, white-space, transform, transform-origin
```

Never emit these properties:

```text
object-fit, object-position, text-transform, user-select, appearance,
float, clear, inset, overflow-wrap, word-wrap, mix-blend-mode,
backdrop-filter, will-change, z-index
```

## Responsive Sizing

Do not use CSS at-rules for responsive behavior. Apply a class to the root node, set a viewport-based root font size with `vw`, and express component dimensions and spacing in `rem`:

```css
.page-root {
  font-size: calc(100vw / 23.4375);
}

.card {
  width: 21.4rem;
  padding: 1rem;
}
```

When that pattern does not fit the layout, use `vw` or `vh` directly, or calculate breakpoints in JavaScript and apply explicit classes. `rpx` is Lynx-specific.

## Images

- Set explicit `width` and `height` on every image.
- To crop an image, give its wrapper explicit dimensions and `overflow: hidden`. Do not use `object-fit` or `object-position`.

## SVG Graphics

- Use Lynx's built-in `<svg>` leaf element for crisp icons, small illustrations, and vector indicators such as circular progress rings or charts.
- Never nest HTML-style child elements (`<path>`, `<circle>`, `<rect>`) inside `<svg>` in `<page>` markup. Pass the full SVG XML string via the `content` attribute (or a URL via `src`) and set explicit CSS `width` and `height` (rendered size comes from CSS rather than `viewBox`).
- To avoid XML entity escaping errors in `<page>` attributes and support dynamic updates (such as `stroke-dashoffset`), declare `<svg id="icon" class="icon" />` or call `__CreateElement("svg", pageId)` and set `__SetAttribute(el, "content", '<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">...</svg>')` in `<script thread="main">`.
- Supported SVG subset: `svg`, `g`, `path`, `circle`, `ellipse`, `rect`, `line`, `polyline`, `polygon`, `defs`, `linearGradient`, `radialGradient`, `stop`, `clipPath`, `use`, `image` (overlay dynamic labels with Lynx `<text>` instead of SVG `<text>`).
