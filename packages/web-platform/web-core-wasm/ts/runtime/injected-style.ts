// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// `injectStyleRules` for a page the engine lays out.
//
// web-core adopts the rules on the shadow root, where one cascade decides
// layout and paint. Here the engine's cascade decides both and its result
// comes back as inline geometry and forwarded values, so a declaration that
// stayed in the browser as well would be applied twice, and differently
// where the engine's result is not forwarded (a value that equals the
// initial one, overridden in the card) or where the rule beats the
// engine-layout sheet (a margin). So each declaration goes to one side:
// `takeEngineRules` removes from the adopted sheet what the engine decides
// and returns it as text for the engine, in the sheet's order.
//
// The browser keeps
//
// - rules whose selector the engine cannot match: the host, pseudo-elements
//   and the pointer and focus states, as they applied before;
// - the properties the engine does not decide (`BROWSER_PROPERTIES`): those
//   stylo's Lynx build does not parse. None moves a box.
//   `src/engine/tests/injected_style.rs` holds the list against the engine,
//   so no property has two owners;
// - custom properties, which cost nothing there and may be read by a rule
//   that stays;
// - every at-rule that holds no style rules, but `@keyframes` goes to the
//   engine too, which runs the animations.
//
// The page writes its selectors for web-core's elements. The engine's
// document has Lynx tags, so in the engine's half the name of a web-core
// element selects every document tag web-core draws with it, and
// `[part="page"]` the page root. In the browser's half there are only plain
// elements, so there a name selects nothing.

const BROWSER_SELECTOR =
  /::|:host|:(?:hover|active|focus|focus-visible|focus-within)\b/;

const BROWSER_PROPERTIES: ReadonlySet<string> = new Set([
  '-webkit-tap-highlight-color',
  '-webkit-text-fill-color',
  '-webkit-text-stroke-color',
  '-webkit-text-stroke-width',
  'accent-color',
  'background-blend-mode',
  'caret-color',
  'color-scheme',
  'forced-color-adjust',
  'isolation',
  'mix-blend-mode',
  'offset-anchor',
  'offset-position',
  'outline-offset',
  'print-color-adjust',
  'resize',
  'rotate',
  'scale',
  'scroll-behavior',
  'scrollbar-color',
  'scrollbar-gutter',
  'scrollbar-width',
  'touch-action',
  'translate',
]);

/** web-core's element names (`LYNX_TAG_TO_HTML_TAG_MAP`) with the document tags each one draws. */
const DOCUMENT_TAGS: Readonly<Record<string, string>> = {
  'x-view': 'view',
  'x-text': 'text',
  'x-image': 'image',
  'lynx-wrapper': 'wrapper',
  'x-list': 'list',
  'x-input': 'input, x-input-ng',
  'x-textarea': 'textarea, x-textarea-ng',
  'x-viewpager-ng': 'viewpager',
  'x-viewpager-item-ng': 'viewpager-item',
  'x-webview': 'webview',
  'x-overlay-ng': 'overlay',
  'x-refresh-view': 'refresh',
  'x-refresh-header': 'refresh-header',
  'x-blur-view': 'blur-view',
  'x-foldview-ng': 'scroll-coordinator',
  'x-foldview-header-ng': 'scroll-coordinator-header',
  'x-foldview-slot-ng': 'scroll-coordinator-slot',
  'x-foldview-slot-drag-ng': 'scroll-coordinator-slot-drag',
  'x-foldview-toolbar-ng': 'scroll-coordinator-toolbar',
  'x-svg': 'svg, lynx-svg',
  'lynx-view': 'frame',
};

const documentSelectors = new Map([[
  '[part="page"]',
  ':is(page, [part="page"])',
]]);
for (const [name, tags] of Object.entries(DOCUMENT_TAGS)) {
  documentSelectors.set(name, `:is(${tags}, ${name})`);
}

/** An attribute selector, or a name with the `.`, `#` or `:` before it. */
const SELECTOR_TOKEN =
  /\[(?:"(?:\\.|[^"\\])*"|[^\]"])*\]|[.#:]*(?:\\.|[-\w]|[^\0-\x7f])+/g;

function documentSelector(selector: string): string {
  return selector.replace(
    SELECTOR_TOKEN,
    (token) => documentSelectors.get(token) ?? token,
  );
}

/**
 * The engine reads the whole block and skips what it has no property for, so
 * a shorthand that holds `var()` reaches it as it was written.
 */
function takeDeclarations(style: CSSStyleDeclaration): string {
  const text = style.cssText;
  for (const name of [...style]) {
    if (!BROWSER_PROPERTIES.has(name) && !name.startsWith('--')) {
      style.removeProperty(name);
    }
  }
  return text;
}

function takeRule(rule: CSSRule): string {
  if (rule instanceof CSSKeyframesRule) return rule.cssText;
  if (rule instanceof CSSStyleRule) {
    if (BROWSER_SELECTOR.test(rule.selectorText)) return '';
    return `${documentSelector(rule.selectorText)} { ${
      takeDeclarations(rule.style)
    } ${takeEngineRules(rule)} }`;
  }
  if (rule instanceof CSSGroupingRule) {
    const prelude = rule.cssText.slice(0, rule.cssText.indexOf('{'));
    return `${prelude}{ ${takeEngineRules(rule)} }`;
  }
  // What follows a nested rule in its parent's block; not in every TypeScript DOM library.
  if (
    Object.prototype.toString.call(rule) === '[object CSSNestedDeclarations]'
  ) return takeDeclarations((rule as CSSStyleRule).style);
  return '';
}

/** Takes what the engine decides out of `rules` and returns it as style sheet text. */
export function takeEngineRules(
  rules: { readonly cssRules: CSSRuleList },
): string {
  return [...rules.cssRules].map(takeRule).join('\n');
}
