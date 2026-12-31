// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { LynxXMLElementNode } from '@lynx-js/lynx-xml/parser';

import { checkInlineStyleAttribute } from './style-check.js';
import type { CheckIssue } from './type-check.js';

// Deprecated Lynx built-in tags and HTML tags that frequently leak from Web
// authoring into `.lynxml` `<page>` trees. Kept as a targeted Map (not a plain
// object, avoiding Object.prototype hits such as `<constructor/>`) so custom
// host native elements (such as `<x-swiper>`, `<video>`, `<map>`) remain allowed.
export const DISALLOWED_PAGE_TAG_HINTS: ReadonlyMap<string, string> = new Map<
  string,
  string
>([
  ['input', 'Use `<x-input>` instead of deprecated `<input>`.'],
  ['textarea', 'Use `<x-textarea>` instead of deprecated `<textarea>`.'],
  ['div', 'Use `<view>` instead of HTML `<div>`.'],
  ['section', 'Use `<view>` instead of HTML `<section>`.'],
  ['article', 'Use `<view>` instead of HTML `<article>`.'],
  ['header', 'Use `<view>` instead of HTML `<header>`.'],
  ['footer', 'Use `<view>` instead of HTML `<footer>`.'],
  ['main', 'Use `<view>` instead of HTML `<main>`.'],
  ['nav', 'Use `<view>` instead of HTML `<nav>`.'],
  ['aside', 'Use `<view>` instead of HTML `<aside>`.'],
  ['form', 'Use `<view>` instead of HTML `<form>`.'],
  ['fieldset', 'Use `<view>` instead of HTML `<fieldset>`.'],
  ['legend', 'Use `<text>` instead of HTML `<legend>`.'],
  ['blockquote', 'Use `<view>` with `<text>` instead of HTML `<blockquote>`.'],
  ['figure', 'Use `<view>` instead of HTML `<figure>`.'],
  ['figcaption', 'Use `<text>` instead of HTML `<figcaption>`.'],
  [
    'details',
    'Build expandable sections with `<view>` and tap handlers instead of HTML `<details>`.',
  ],
  ['summary', 'Use `<view>` with `<text>` instead of HTML `<summary>`.'],
  ['ul', 'Use `<view>` instead of HTML `<ul>`.'],
  ['ol', 'Use `<view>` instead of HTML `<ol>`.'],
  ['li', 'Use `<view>` instead of HTML `<li>`.'],
  ['dl', 'Use `<view>` instead of HTML `<dl>`.'],
  ['dt', 'Use `<text>` instead of HTML `<dt>`.'],
  ['dd', 'Use `<text>` instead of HTML `<dd>`.'],
  [
    'button',
    'Use a tappable `<view>` containing `<text>` instead of HTML `<button>`.',
  ],
  ['a', 'Use `<view>` or `<text>` with tap handling instead of HTML `<a>`.'],
  ['span', 'Use `<text>` instead of HTML `<span>`.'],
  ['p', 'Use `<text>` instead of HTML `<p>`.'],
  ['h1', 'Use `<text>` instead of HTML `<h1>`.'],
  ['h2', 'Use `<text>` instead of HTML `<h2>`.'],
  ['h3', 'Use `<text>` instead of HTML `<h3>`.'],
  ['h4', 'Use `<text>` instead of HTML `<h4>`.'],
  ['h5', 'Use `<text>` instead of HTML `<h5>`.'],
  ['h6', 'Use `<text>` instead of HTML `<h6>`.'],
  ['label', 'Use `<text>` instead of HTML `<label>`.'],
  ['strong', 'Use `<text>` with CSS `font-weight` instead of HTML `<strong>`.'],
  ['em', 'Use `<text>` with CSS `font-style` instead of HTML `<em>`.'],
  ['b', 'Use `<text>` with CSS `font-weight` instead of HTML `<b>`.'],
  ['i', 'Use `<text>` with CSS `font-style` instead of HTML `<i>`.'],
  ['small', 'Use `<text>` with CSS `font-size` instead of HTML `<small>`.'],
  [
    'mark',
    'Use `<text>` with CSS `background-color` instead of HTML `<mark>`.',
  ],
  ['sup', 'Use `<text>` instead of HTML `<sup>`.'],
  ['sub', 'Use `<text>` instead of HTML `<sub>`.'],
  ['pre', 'Use `<text>` instead of HTML `<pre>`.'],
  ['code', 'Use `<text>` instead of HTML `<code>`.'],
  ['img', 'Use `<image>` instead of HTML `<img>`.'],
  ['picture', 'Use `<image>` instead of HTML `<picture>`.'],
  ['source', 'Set `src` directly on `<image>` instead of HTML `<source>`.'],
  ['br', 'Use separate `<text>` nodes or `\\n` instead of HTML `<br>`.'],
  ['hr', 'Use a styled `<view>` instead of HTML `<hr>`.'],
  [
    'select',
    'Build custom selection controls with `<view>` and `<text>` instead of HTML `<select>`.',
  ],
  [
    'option',
    'Build custom selection controls with `<view>` and `<text>` instead of HTML `<option>`.',
  ],
  ['table', 'Use `<view>` with flex layout instead of HTML `<table>`.'],
  ['thead', 'Use `<view>` with flex layout instead of HTML `<thead>`.'],
  ['tbody', 'Use `<view>` with flex layout instead of HTML `<tbody>`.'],
  ['tr', 'Use `<view>` with `flex-direction: row` instead of HTML `<tr>`.'],
  ['td', 'Use `<view>` instead of HTML `<td>`.'],
  ['th', 'Use `<view>` instead of HTML `<th>`.'],
  [
    'iframe',
    'HTML `<iframe>` is not supported in `.lynxml`; embed Lynx sub-views with `<frame>` if needed.',
  ],
  [
    'link',
    'HTML `<link>` is not supported in `<page>`; place `<style>` directly under `<lynx>`.',
  ],
  ['meta', 'HTML `<meta>` is not supported in `.lynxml`.'],
  [
    'html',
    'Remove HTML document wrapper tags (`<html>`, `<head>`, `<body>`); `.lynxml` uses `<lynx>` and `<page>`.',
  ],
  [
    'head',
    'Remove HTML document wrapper tags (`<html>`, `<head>`, `<body>`); `.lynxml` uses `<lynx>` and `<page>`.',
  ],
  [
    'body',
    'Remove HTML document wrapper tags (`<html>`, `<head>`, `<body>`); `.lynxml` uses `<lynx>` and `<page>`.',
  ],
  [
    'script',
    'Place `<script thread="main">` directly under `<lynx>`, never inside `<page>`.',
  ],
  ['style', 'Place `<style>` directly under `<lynx>`, never inside `<page>`.'],
]);

// Built-in Lynx elements where CSS-only layout/paint properties must never be
// written as XML attributes (for example `<view visibility="hidden">` triggers
// Android `IllegalArgumentException: String cannot be cast to int`). Restricting
// to built-ins avoids false positives on custom host elements such as
// `<x-popup position="bottom">`.
const BUILTIN_LYNX_ELEMENTS = new Set<string>([
  'page',
  'view',
  'text',
  'raw-text',
  'inline-text',
  'inline-image',
  'inline-truncation',
  'image',
  'scroll-view',
  'frame',
  'wrapper',
  'svg',
]);

// Unambiguous CSS-only layout/paint properties (intentionally excluding names
// like `content`, `width`, `height`, `color`, or `direction` that may appear
// as legitimate element attributes such as `<svg content="...">`).
const CSS_ONLY_XML_ATTRIBUTES = new Set<string>([
  'visibility',
  'display',
  'opacity',
  'position',
  'top',
  'right',
  'bottom',
  'left',
  'min-width',
  'max-width',
  'min-height',
  'max-height',
  'z-index',
  'flex',
  'flex-grow',
  'flex-shrink',
  'flex-basis',
  'flex-direction',
  'flex-wrap',
  'align-items',
  'align-self',
  'align-content',
  'justify-content',
  'gap',
  'row-gap',
  'column-gap',
  'margin',
  'margin-top',
  'margin-right',
  'margin-bottom',
  'margin-left',
  'padding',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'border',
  'border-top',
  'border-right',
  'border-bottom',
  'border-left',
  'border-width',
  'border-style',
  'border-color',
  'border-radius',
  'border-top-left-radius',
  'border-top-right-radius',
  'border-bottom-left-radius',
  'border-bottom-right-radius',
  'background',
  'background-color',
  'background-image',
  'background-position',
  'background-size',
  'background-repeat',
  'font-size',
  'font-weight',
  'font-style',
  'font-family',
  'line-height',
  'letter-spacing',
  'text-align',
  'text-overflow',
  'text-decoration',
  'text-shadow',
  'white-space',
  'overflow',
  'transform',
  'transform-origin',
  'pointer-events',
  'box-shadow',
  'box-sizing',
]);

export const SVG_LEAF_HINT: string =
  'Pass SVG XML via the `content` attribute (or `src` URL) on `<svg>` and set explicit CSS `width` and `height`. For complex or dynamic SVG, call `__SetAttribute(el, "content", "<svg ...>...</svg>")` in `<script thread="main">`.';

function reportPageError(
  offset: number,
  message: string,
  hint: string,
  toLineColumn: (docOffset: number) => { line: number; column: number },
  issues: CheckIssue[],
): void {
  const { line, column } = toLineColumn(offset);
  issues.push({
    line,
    column,
    code: 'page-error',
    message,
    hint,
  });
}

function checkElementAttributes(
  node: LynxXMLElementNode,
  lowerTag: string,
  toLineColumn: (docOffset: number) => { line: number; column: number },
  issues: CheckIssue[],
): void {
  const isBuiltin = BUILTIN_LYNX_ELEMENTS.has(lowerTag);
  for (const attr of node.attributes) {
    const lowerAttr = attr.name.toLowerCase();
    if (lowerAttr === 'style' && attr.hasValue) {
      checkInlineStyleAttribute(attr.value, attr.offset, toLineColumn, issues);
      continue;
    }
    if (isBuiltin && CSS_ONLY_XML_ATTRIBUTES.has(lowerAttr)) {
      reportPageError(
        attr.offset,
        `CSS property \`${attr.name}\` cannot be set as an XML attribute on \`<${node.tag}>\`.`,
        `Move \`${attr.name}\` into a CSS class in \`<style>\` or into the element's \`style="..."\` attribute.`,
        toLineColumn,
        issues,
      );
    }
  }
}

export function checkPageTree(
  page: LynxXMLElementNode,
  toLineColumn: (docOffset: number) => { line: number; column: number },
  issues: CheckIssue[],
): void {
  const stack: LynxXMLElementNode[] = [page];

  while (stack.length > 0) {
    const node = stack.pop()!;
    const lowerTag = node === page ? 'page' : node.tag.toLowerCase();

    if (node !== page) {
      const disallowedHint = DISALLOWED_PAGE_TAG_HINTS.get(lowerTag);
      if (disallowedHint !== undefined) {
        reportPageError(
          node.offset,
          `Element \`<${node.tag}>\` is not supported in \`.lynxml\` \`<page>\`.`,
          disallowedHint,
          toLineColumn,
          issues,
        );
      }
    }

    checkElementAttributes(node, lowerTag, toLineColumn, issues);

    if (lowerTag === 'svg') {
      const firstElementChild = node.children.find(
        (child) => child.type === 'element',
      );
      if (firstElementChild !== undefined) {
        reportPageError(
          firstElementChild.offset,
          `Lynx \`<svg>\` does not support child elements such as \`<${firstElementChild.tag}>\`.`,
          SVG_LEAF_HINT,
          toLineColumn,
          issues,
        );
        // Do not descend into SVG child elements to avoid cascading tag errors.
        continue;
      }
    }

    for (let i = node.children.length - 1; i >= 0; i -= 1) {
      const child = node.children[i]!;
      if (child.type === 'element') {
        stack.push(child);
      }
    }
  }
}
