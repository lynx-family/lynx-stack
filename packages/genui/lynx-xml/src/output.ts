// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { parseLynxXML } from '@lynx-js/lynx-xml/parser';
import { compileLynxXMLPage } from '@lynx-js/lynx-xml/transform';

const LYNX_XML_DOCTYPE = '<!doctype lynx>';
const LYNX_XML_ROOT_END = '</lynx>';

/**
 * Find the index right after the opening `<lynx ...>` tag while skipping quoted attributes.
 * @internal
 */
export function findLynxRootOpenTagEnd(source: string): number {
  const rootStart = source.search(/<lynx(?=[ \t\n\r\f>])/u);
  if (rootStart < 0) return -1;
  let quote: string | null = null;
  for (let index = rootStart + 1; index < source.length; index += 1) {
    const ch = source[index]!;
    if (quote !== null) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === '\'') {
      quote = ch;
      continue;
    }
    if (ch === '>') return index + 1;
  }
  return -1;
}

function extractDocumentSlice(value: string): string {
  const doctypeStart = value.indexOf(LYNX_XML_DOCTYPE);
  const rootStart = value.search(/<lynx\b/u);
  const start = doctypeStart >= 0 ? doctypeStart : rootStart;
  if (start < 0) return '';

  const end = value.lastIndexOf(LYNX_XML_ROOT_END);
  const artifact = value.slice(
    start,
    end >= start ? end + LYNX_XML_ROOT_END.length : undefined,
  ).trimEnd();
  return doctypeStart >= 0
    ? artifact
    : `${LYNX_XML_DOCTYPE}\n${artifact}`;
}

function isCompleteArtifactCandidate(slice: string): boolean {
  return (
    slice.endsWith(LYNX_XML_ROOT_END)
    && !slice.includes('<![CDATA[')
    && parseLynxXML(slice).success
  );
}

/**
 * Extract complete or partial source for internal normalization and assembly.
 * @internal
 */
export function extractLynxXmlArtifact(value: string): string {
  // Prefer a fenced block containing a valid, complete artifact so surrounding
  // prose or earlier example snippets mentioning `<lynx>` do not contaminate extraction.
  const fencedPattern = /^```[^\n]*\n([\s\S]*?)^```[ \t]*$/gmu;
  let firstClosedFence: string | undefined;
  let firstPartialFence: string | undefined;
  for (const match of value.matchAll(fencedPattern)) {
    const body = match[1]!;
    if (!body.includes(LYNX_XML_DOCTYPE) && !/<lynx\b/u.test(body)) continue;
    const slice = extractDocumentSlice(body);
    if (isCompleteArtifactCandidate(slice)) return slice;
    if (slice.endsWith(LYNX_XML_ROOT_END)) {
      firstClosedFence ??= slice;
    } else {
      firstPartialFence ??= slice;
    }
  }
  const rawSlice = extractDocumentSlice(value);
  if (isCompleteArtifactCandidate(rawSlice)) return rawSlice;
  if (firstClosedFence !== undefined) return firstClosedFence;
  if (rawSlice.endsWith(LYNX_XML_ROOT_END)) return rawSlice;
  return firstPartialFence ?? rawSlice;
}

/**
 * Extract, normalize, and validate the document-level contract of a Lynx XML artifact.
 *
 * Accepts a declarative `<page>` with an optional main script or a script-only
 * document. Does not execute scripts or validate JavaScript or CSS.
 *
 * @throws Error when the document-level contract is invalid.
 * @example
 * ```ts
 * const source = normalizeLynxXmlArtifact(modelResponse);
 * // Pass the normalized source to the renderer.
 * ```
 */
export function normalizeLynxXmlArtifact(value: string): string {
  const source = extractLynxXmlArtifact(value);
  if (!source) {
    throw new Error('Lynx XML agent returned no <!doctype lynx> artifact');
  }
  if (!source.endsWith(LYNX_XML_ROOT_END)) {
    throw new Error('Lynx XML artifact is missing the closing </lynx> tag');
  }
  if (source.includes('<![CDATA[')) {
    throw new Error('Lynx XML artifacts must not use CDATA sections');
  }
  const doc = parseLynxXML(source);
  if (!doc.success) throw new Error(doc.error.formattedMessage);
  return source;
}

/**
 * Prepare an assembled artifact for native hosts that require a main-thread script.
 * Leaves script-only documents unchanged.
 */
export function toNativeLynxXmlArtifact(source: string): string {
  const doc = parseLynxXML(source);
  if (!doc.success) throw new Error(doc.error.formattedMessage);
  if (!doc.page) return source;
  const result = compileLynxXMLPage(source);
  if (!result.success) throw new Error(result.message);
  return result.xml;
}
