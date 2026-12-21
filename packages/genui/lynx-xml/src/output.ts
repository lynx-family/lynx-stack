// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { parseLynxXML, validateLynxXMLPage } from '@lynx-js/lynx-xml/parser';
import { compileLynxXMLPage } from '@lynx-js/lynx-xml/transform';

const LYNX_XML_DOCTYPE = '<!doctype lynx>';
const LYNX_XML_ROOT_END = '</lynx>';

/**
 * Extract a complete or in-progress Lynx XML artifact from prose or code fences.
 *
 * Prepends `<!doctype lynx>` when a `<lynx>` root starts without one, and keeps
 * partial documents available for streaming viewers. Returns `''` when no
 * document start is present.
 */
export function extractLynxXmlArtifact(value: string): string {
  const doctypeStart = value.indexOf(LYNX_XML_DOCTYPE);
  const rootStart = value.search(/<lynx(?=[\s>]|$)/u);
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
  if (doc.page) {
    const page = validateLynxXMLPage(doc.page);
    if (!page.success) throw new Error(page.message);
  }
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
