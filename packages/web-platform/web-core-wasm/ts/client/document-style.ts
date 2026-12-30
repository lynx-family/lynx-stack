// Copyright 2023 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Derived from `packages/web-platform/web-core`,
// `css/index.css` lines 7-56.
//
// web-core's client entry imports `css/index.css`, and the application's
// bundler places that sheet among the page's own. This package has no style
// sheet, so that one module is all a page loads: the same rules are a string
// here, and the entry inserts them as one `<style>` element, the first child
// of `document.head`, once per document: every sheet the page declares comes
// later in the cascade, so a page rule of the same specificity wins, as it
// does when an application imports web-core's CSS before its own. The element
// carries `data-lynx-view-document-style`, and a second copy of this module
// (loaded under another URL) finds it by that attribute. Each view adopts the
// same rules in its shadow root, as web-core's `in_shadow.css` imports
// `index.css`: a `LynxViewElement` inside another view's shadow tree gets
// them from there.
// They size the `LynxViewElement` host, keep it hidden until the runtime shows
// it, and define the unit variables a card's styles read. The `@property`
// registrations after line 56 of the upstream file are not copied: they
// serve web-core's flex and linear emulation, which the engine's layout
// replaces.

import { lynxViewTag } from '../shared/lynx-view-tag.js';

export const lynxViewDocumentCss: string = `
:host,
${lynxViewTag} {
  contain: strict;
  display: none;
  width: 100%;
  container-name: lynx-view;
  container-type: inline-size;
  --rpx-unit: calc(1cqw / 7.5);
  --ppx-unit: 1cqw;
  --vw-unit: 1cqw;
  --vh-unit: 1cqh;
  --sp-unit: 1px;
}

:host([transform-vh]),
${lynxViewTag}[transform-vh] {
  container-type: size;
}

:host([ssr]),
${lynxViewTag}[ssr] {
  display: flex;
}

:host([width="auto"]),
${lynxViewTag}[width="auto"] {
  --lynx-view-width: 100%;
  width: var(--lynx-view-width);
  inline-size: var(--lynx-view-width);
}

:host([height="auto"]),
:host([auto-height]),
:host([width="auto"]),
${lynxViewTag}[height="auto"],
${lynxViewTag}[auto-height],
${lynxViewTag}[width="auto"] {
  contain: content;
}

[part="page"],
${lynxViewTag}::part(page) {
  height: 100%;
  width: 100%;
  --rpx-unit: inherit;
  --ppx-unit: inherit;
  --vw-unit: inherit;
  --vh-unit: inherit;
  --sp-unit: inherit;
}
`;

/** The attribute that marks the document-level `<style>` element. */
export const documentStyleAttribute = 'data-lynx-view-document-style';

/** Inserts the document-level `LynxViewElement` rules as the first child of `document.head`, once per document. */
export function installLynxViewDocumentStyle(): void {
  const head = document.head;
  if (
    head.querySelector(`:scope > style[${documentStyleAttribute}]`) !== null
  ) return;
  const style = document.createElement('style');
  style.setAttribute(documentStyleAttribute, '');
  style.textContent = lynxViewDocumentCss;
  head.prepend(style);
}

let shared: CSSStyleSheet | undefined;

/** The same rules as one constructed sheet, for the shadow root of every view. */
export function lynxViewDocumentSheet(): CSSStyleSheet {
  if (shared === undefined) {
    shared = new CSSStyleSheet();
    shared.replaceSync(lynxViewDocumentCss);
  }
  return shared;
}
