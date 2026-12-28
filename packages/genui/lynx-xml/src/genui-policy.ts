// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/**
 * Single-block source rules enforced on GenUI-generated `.lynxml` artifacts.
 * Maintained by GenUI rather than lower-layer format skills so general `.lynxml`
 * documentation can evolve independently for multi-resource documents.
 */
export const GENUI_SOURCE_BLOCK_POLICY: string = `
## GenUI Source Block Policy

- Start standalone documents with lowercase \`<!doctype lynx>\` followed by one
  lowercase \`<lynx engine-version="...">\` root and close with \`</lynx>\`.
- Do not add an XML declaration (\`<?xml ...?>\`), CDATA sections (\`<![CDATA[\`),
  or a \`<config>\` block.
- Include at most one inline \`<style>\` block (with no attributes) and at most
  one inline \`<script thread="main">\` block (with only its quoted \`thread\`
  attribute). Do not emit \`<script src>\`, \`<style src>\`, or \`<base>\`.
- Keep CSS and JavaScript source text raw inside \`<style>\` and \`<script>\`; do
  not XML-escape script operators or wrap blocks in CDATA.
- Write closing tags without internal whitespace (\`</style>\`, \`</script>\`,
  \`</lynx>\`).
- Never place a literal \`</script>\` or \`</style>\` closing sequence (including
  optional whitespace before \`>\`, such as \`</script >\`) inside the matching
  source block, even inside a string literal or comment.
- Keep \`.lynxml\` source lean because the engine parses it at load time: do not
  inline large Base64 fonts or images into \`<style>\` or \`<script>\`.
`.trim();

/** Conservative Lynx CSS property allowlist for GenUI-generated `.lynxml` pages. */
export const GENUI_CSS_ALLOWED_PROPERTIES: string = `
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
`.trim();

/** CSS properties explicitly forbidden in GenUI-generated `.lynxml` pages. */
export const GENUI_CSS_FORBIDDEN_PROPERTIES: string = `
object-fit, object-position, text-transform, user-select, appearance,
float, clear, inset, overflow-wrap, word-wrap, mix-blend-mode,
backdrop-filter, will-change, z-index
`.trim();

/**
 * Conservative styling policy owned by GenUI so LLM-generated `.lynxml` pages
 * stay within a decoding-safe CSS subset without restricting human authoring
 * in `@lynx-js/skill-vanilla-lynx`.
 */
export const GENUI_STYLE_POLICY: string = `
## GenUI Style Policy

Treat the rules below as a strict authoring surface for generated output: an
unknown property can make decoding fail rather than merely dropping the
declaration.

#### Runtime Style Application

- Apply classes with \`__SetClasses()\` or \`__AddClass()\`. Reserve \`__SetInlineStyles()\` for runtime-computed values; browser DOM and CSSOM style APIs are unavailable.
- Encode state, hierarchy, and item position in explicit class names so styles never depend on structural selectors.
- When targeting Lynx 3.5 or newer, use \`pointer-events: none\` for a passive overlay and \`pointer-events: auto\` to restore hit testing.
- When targeting older Lynx versions without CSS \`pointer-events\` support, set \`__SetAttribute(node, "user-interaction-enabled", false)\` on the Element PAPI node instead. \`user-interaction-enabled\` is an Element attribute with a boolean value, never a CSS property.

#### Strict Authoring Rules

- Use only syntax supported by Lynx. If support is uncertain, omit it.
- Put all visible text in \`text\` nodes. Set \`color\` directly on the \`text\` node because a parent view may not pass it down.
- Use simple class selectors only. Do not use pseudo-classes, pseudo-elements, descendant, child, or sibling selectors, or broad tag selectors. Any occurrence of selectors such as \`:first-child\`, \`:last-child\`, \`:nth-child()\`, \`:nth-of-type()\`, \`::before\`, or \`::after\` is invalid output even if the CSS parser accepts it. Use explicit classes for state or item position and real Element PAPI nodes for generated content.
- Do not rely on browser assumptions: there is no DOM, CSSOM, HTML default semantics, Web block flow, body behavior, or margin collapsing.
- Do not use \`@media\`, \`@supports\`, \`@layer\`, \`@keyframes\`, CSS variables, vendor-prefixed properties, or invented properties.
- Do not use \`z-index\`.
- Choose \`display: flex\` explicitly with \`flex-direction: column\` for a vertical stack or \`flex-direction: row\` for a horizontal row. Inline flow is unavailable.
- Flex items default to \`flex-shrink: 1\`. Set \`flex-shrink: 0\` explicitly on fixed-size icons, badges, or buttons inside flex containers so they are not compressed.
- Treat the default box model as \`border-box\`; set \`box-sizing\` explicitly when exact parity matters.
- The default \`position\` is \`relative\`. Do not use \`position: static\`.
- Set \`white-space: normal\` to allow wrapping or \`white-space: nowrap\` to keep text on one line.
- Do not use \`text-transform\`; output the final text casing directly.
- For ellipsis, use exactly \`white-space: nowrap; overflow: hidden; text-overflow: ellipsis\`.

#### Web Margin Collapse Migration

Web can collapse adjacent vertical margins instead of adding them. Lynx never collapses margins, so copied Web margins can add together and cause offset errors.

For normal-flow spacing, prefer a container \`gap\`, margin on only one side of adjacent siblings, or parent padding. Use \`position: relative\` with \`left\` or \`top\` only for an intentional visual offset: it does not reserve space at the rendered position and can overlap nearby content.

#### Runtime Transform Geometry

A node whose \`transform\` changes after the initial render must already have a non-zero layout box and an initial \`transform\` before the first flush. Animate the visible box or a non-zero stage rather than a zero-size positioning wrapper. Keep gesture calculations in the same responsive coordinate space as the rendered target; do not combine a percentage-positioned visual center with coordinates hard-coded for one device size.

#### CSS Property Allowlist

Emit only the properties below. This allowlist is an upper bound: a listed property does not make every value or shorthand combination valid, so omit any syntax whose Lynx support is uncertain.

${GENUI_CSS_ALLOWED_PROPERTIES}

Never emit these properties:

${GENUI_CSS_FORBIDDEN_PROPERTIES}

#### Responsive Sizing

Do not use CSS at-rules for responsive behavior. Apply a class to the root node, set a viewport-based root font size with \`vw\`, and express component dimensions and spacing in \`rem\`. When that pattern does not fit the layout, use \`vw\` or \`vh\` directly, or calculate breakpoints in JavaScript and apply explicit classes. \`rpx\` is Lynx-specific.

#### Images

- Set explicit \`width\` and \`height\` on every image.
- To crop an image, give its wrapper explicit dimensions and \`overflow: hidden\`. Do not use \`object-fit\` or \`object-position\`.
`.trim();
