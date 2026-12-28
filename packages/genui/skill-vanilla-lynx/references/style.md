# Lynx Style Reference

Use this reference for Lynx layout, runtime styling, and key differences from
browser CSS. For authoritative property, value, and version compatibility across
Android, iOS, Harmony, and Web backends, consult `lynx-check-css-support` and
`lynx-api-docs`.

## Runtime Style Application

- Apply classes with `__SetClasses()` (pass `""` to clear) or `__AddClass()`.
  Reserve `__SetInlineStyles()` for runtime-computed values; browser DOM and
  CSSOM style APIs are unavailable.
- Encode state and item position in explicit class names rather than structural
  pseudo-selectors (`:first-child`, `:nth-child()`, `::before`, `::after`).
- When targeting Lynx 3.5 or newer, use `pointer-events: none` for a passive
  overlay and `pointer-events: auto` to restore hit testing.
- When targeting older Lynx versions without CSS `pointer-events` support, set
  `__SetAttribute(node, "user-interaction-enabled", false)` on the Element PAPI
  node instead. `user-interaction-enabled` is an element attribute with a
  boolean value, never a CSS property.

## Core Layout and Styling Differences from Web

- There is no DOM, CSSOM, HTML default semantics, Web block/inline flow, or
  margin collapsing.
- Put all visible text inside `<text>` (or `<inline-text>`) nodes. Set `color`
  directly on the `<text>` node because a parent `<view>` may not pass it down.
- Choose `display: flex`, `display: linear`, or `display: grid` explicitly
  (with `flex`, set `flex-direction: column` or `flex-direction: row`). Inline
  flow is unavailable.
- Flex items default to `flex-shrink: 1`. Set `flex-shrink: 0` explicitly on
  fixed-size icons, badges, or buttons inside flex containers so they are not
  compressed.
- Default `box-sizing` is `border-box`; set it explicitly when exact parity
  matters.
- Default `position` is `relative` (not `static`).
- Set `white-space: normal` to wrap text or `white-space: nowrap` to keep it on
  one line. For ellipsis, use
  `white-space: nowrap; overflow: hidden; text-overflow: ellipsis`.
- Do not rely on unsupported browser-only layout/CSS features such as `float`,
  `clear`, `object-fit`, `object-position`, `user-select`, `appearance`, or
  `backdrop-filter`. Verify newer features (such as `@keyframes`, CSS custom
  properties, `z-index`, or `filter`) against your target SDK version with
  `lynx-check-css-support`.

## Web Margin Collapse Migration

Web collapses adjacent vertical margins; Lynx never collapses margins, so copied
Web margins add together and shift layout. Prefer container `gap`, margin on one
side of adjacent siblings, or parent padding. Use `position: relative` with
`left` or `top` only for intentional visual offsets because it does not reserve
space at the rendered position.

## Runtime Transform Geometry

A node whose `transform` changes after the initial render must already have a
non-zero layout box and an initial `transform` before the first flush. Animate
the visible box or a non-zero stage rather than a zero-size positioning wrapper.
Keep gesture calculations in the same responsive coordinate space as the
rendered target; do not mix percentage-positioned visuals with hard-coded device
coordinates.

## Responsive Sizing

`@media` is not a general browser-equivalent responsive tool in Lynx. For
viewport-scaled layouts, apply a root class with a viewport-based `font-size` in
`vw` and express dimensions in `rem`:

```css
.page-root {
  font-size: calc(100vw / 23.4375);
}

.card {
  width: 21.4rem;
  padding: 1rem;
}
```

Alternatively, use `vw`, `vh`, Lynx-specific `rpx`, or compute breakpoints from
`lynx.SystemInfo` and apply explicit classes.

## Images

- Set explicit `width` and `height` on every `<image>`.
- To crop an image, give its wrapper explicit dimensions and `overflow: hidden`
  (or use `<image>`'s Lynx `mode` attribute such as `aspectFill` / `aspectFit`)
  rather than CSS `object-fit` or `object-position`.
