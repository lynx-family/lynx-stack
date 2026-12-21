// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { lowerLynxXMLPage } from './lowerLynxXMLPage.js';
import { parseLynxXML } from '../parser/index.js';

/**
 * A standalone Lynx XML document or a conversion error.
 *
 * @public
 */
export type CompileLynxXMLPageResult =
  | { success: true; xml: string }
  | { success: false; message: string };

/**
 * Converts a declarative `<page>` document to standalone Lynx XML for runtimes that require a main-thread script.
 *
 * The generated script registers page creation before the original main-thread
 * script runs. The document retains its engine version, configuration, background
 * script and styles.
 *
 * @param source - A Lynx XML document containing a `<page>` section.
 * @returns The converted XML or a message describing the parse or transform error.
 * @example
 * ```ts
 * import { compileLynxXMLPage } from '@lynx-js/lynx-xml/transform';
 *
 * const result = compileLynxXMLPage(
 *   '<lynx engine-version="4.2"><page><text>Hello</text></page></lynx>',
 * );
 * if (!result.success) throw new Error(result.message);
 * console.log(result.xml);
 * ```
 * @public
 */
export function compileLynxXMLPage(source: string): CompileLynxXMLPageResult {
  const doc = parseLynxXML(source);
  if (!doc.success) {
    return { success: false, message: doc.error.formattedMessage };
  }
  if (!doc.page) {
    return { success: false, message: 'Expected a <page> section.' };
  }

  const lowered = lowerLynxXMLPage(doc.page);
  if (!lowered.success) return lowered;

  // A decoded text node or attribute can contain a literal closing script tag.
  const createPage = lowered.script
    .replaceAll('</script>', '<\\/script>')
    .replaceAll('\n', '\n    ');
  const config = doc.config
    ? ` config='${JSON.stringify(doc.config).replaceAll('\'', '\\u0027')}'`
    : '';
  const sections: string[] = [];
  if (doc.style !== undefined) {
    sections.push(`  <style>${doc.style}</style>`);
  }
  sections.push(
    `  <script thread="main">
    ${createPage}
${doc.mainThreadScript ?? '  '}</script>`,
  );
  if (doc.backgroundThreadScript !== undefined) {
    sections.push(
      `  <script thread="background">${doc.backgroundThreadScript}</script>`,
    );
  }

  const quote = doc.engineVersion.includes('"') ? '\'' : '"';
  const xml = `<!doctype lynx>
<lynx engine-version=${quote}${doc.engineVersion}${quote}${config}>
${sections.join('\n\n')}
</lynx>
`;
  const result = parseLynxXML(xml);
  return result.success
    ? { success: true, xml }
    : { success: false, message: result.error.formattedMessage };
}
