// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { findUnresolvedExternalCSSReference } from './cssReferences.js';
import { lowerLynxXMLPage } from './lowerLynxXMLPage.js';
import { groupLynxXMLResources, mergeLynxXMLScripts } from './resources.js';
import {
  parseLynxXML,
  parseLynxXMLResources,
  validateLynxXMLPage,
} from '../parser/index.js';
import type { LynxXMLResource } from '../parser/index.js';

const CLOSING_SCRIPT_PATTERN = /<\/script[\t\n\f\r ]*>/iu;
const CLOSING_STYLE_PATTERN = /<\/style[\t\n\f\r ]*>/iu;

const HIERARCHICAL_SCHEMES = new Set([
  'http:',
  'https:',
  'ws:',
  'wss:',
  'ftp:',
  'file:',
]);

function formatDiagnosticUrl(raw: string): string {
  try {
    const parsed = new URL(raw);
    if (!HIERARCHICAL_SCHEMES.has(parsed.protocol)) {
      return `${parsed.protocol}...`;
    }
    parsed.username = '';
    parsed.password = '';
    const hasSearch = parsed.search.length > 0;
    const hasHash = parsed.hash.length > 0;
    parsed.search = '';
    parsed.hash = '';
    return `${parsed.href}${hasSearch ? '?...' : ''}${hasHash ? '#...' : ''}`;
  } catch {
    return raw;
  }
}

function validateInlineBlockContent(
  kind: LynxXMLResource['kind'],
  content: string,
  label: string,
): string | undefined {
  if (kind === 'style') {
    if (CLOSING_STYLE_PATTERN.test(content)) {
      return `Cannot merge style resource containing '</style>' closing sequence: ${label}`;
    }
    return undefined;
  }
  if (content.startsWith('#!')) {
    return `Cannot merge ${kind} script resource starting with '#!': ${label}`;
  }
  if (CLOSING_SCRIPT_PATTERN.test(content)) {
    return `Cannot merge ${kind} script resource containing '</script>' closing sequence: ${label}`;
  }
  return undefined;
}

/**
 * A standalone Lynx XML document or a conversion error.
 *
 * @public
 */
export type CompileLynxXMLPageResult =
  | { success: true; xml: string }
  | { success: false; message: string };

/**
 * Selects the compatibility transforms for a standalone Lynx XML document.
 *
 * @public
 */
export interface CompileLynxXMLPageOptions {
  /**
   * Keep the declarative `<page>` when the host can create it natively.
   *
   * @defaultValue `false`
   */
  preservePage?: boolean;
  /**
   * Combine inline scripts per thread and styles in declaration order for hosts
   * that accept only one block of each kind. External resources require
   * `resolvedResources`.
   *
   * @defaultValue `false`
   */
  mergeResources?: boolean;
  /**
   * Pre-resolved text contents for external `src` resources, keyed by the
   * canonical URL returned by `parseLynxXMLResources`. Used only when
   * `mergeResources` is `true`.
   */
  resolvedResources?: ReadonlyMap<string, string>;
}

/**
 * Prepares a standalone Lynx XML document for the target host.
 *
 * By default, the generated script registers page creation before the original
 * main-thread script runs. Set `preservePage` to keep the original document
 * unchanged, or `mergeResources` to combine inline resources.
 *
 * @param source - A Lynx XML document. Script-only input requires an explicit compatibility option.
 * @param options - Host compatibility settings, independent of the declared engine version.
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
export function compileLynxXMLPage(
  source: string,
  options: CompileLynxXMLPageOptions = {},
): CompileLynxXMLPageResult {
  const {
    preservePage = false,
    mergeResources = false,
    resolvedResources,
  } = options;
  const doc = parseLynxXMLResources(source);
  if (!doc.success) {
    return { success: false, message: doc.error.formattedMessage };
  }
  if (!doc.page && !preservePage && !mergeResources) {
    return { success: false, message: 'Expected a <page> section.' };
  }

  let createPage: string | undefined;
  if (preservePage) {
    if (doc.page) {
      const validated = validateLynxXMLPage(doc.page);
      if (!validated.success) {
        return { success: false, message: validated.message };
      }
    }
    if (!mergeResources) return { success: true, xml: source };
  } else if (doc.page) {
    const lowered = lowerLynxXMLPage(doc.page);
    if (!lowered.success) return lowered;
    createPage = lowered.script.replaceAll('\n', '\n    ');
  }

  if (!mergeResources) {
    const inlineGroups = groupLynxXMLResources(
      doc.resources.filter(resource => resource.src === undefined),
    );
    const external = doc.resources.find(resource => resource.src !== undefined);
    if (
      doc.page
      && (external
        || Object.values(inlineGroups).some(group => group.length > 1))
    ) {
      // Preserve base URLs and script boundaries. Register the page before
      // the original scripts even when they precede the page.
      const start = doc.rootOpenTagEndOffset;
      const xml = source.slice(0, start)
        + `\n  <script thread="main">\n    ${createPage}\n  </script>`
        + source.slice(start, doc.page.offset)
        + source.slice(doc.page.endOffset);
      return { success: true, xml };
    }
  }

  const resolvedInline: Array<{
    kind: LynxXMLResource['kind'];
    content: string;
    src?: undefined;
  }> = [];
  for (const resource of doc.resources) {
    if (resource.src === undefined) {
      if (mergeResources) {
        const closingError = validateInlineBlockContent(
          resource.kind,
          resource.content,
          'inline block',
        );
        if (closingError !== undefined) {
          return { success: false, message: closingError };
        }
      }
      resolvedInline.push(resource);
      continue;
    }
    const displaySrc = formatDiagnosticUrl(resource.src);
    if (resource.async) {
      return {
        success: false,
        message: `Cannot merge async ${resource.kind} resource: ${displaySrc}`,
      };
    }
    const rawContent = resolvedResources?.get(resource.src);
    if (rawContent === undefined) {
      return {
        success: false,
        message: `Resolve src before merging LynXML resources: ${displaySrc}`,
      };
    }
    // Strip a single leading UTF-8 BOM so hashbangs and merged CSS selectors
    // behave identically across file and network loaders.
    const content = rawContent.startsWith('\uFEFF')
      ? rawContent.slice(1)
      : rawContent;
    if (resource.kind === 'style') {
      const unresolved = findUnresolvedExternalCSSReference(content);
      if (unresolved !== undefined) {
        return {
          success: false,
          message: unresolved.kind === 'import'
            ? `Cannot merge external stylesheet containing @import: ${displaySrc}`
            : `Cannot merge external stylesheet containing relative ${unresolved.ref}: ${displaySrc}`,
        };
      }
    }
    const closingError = validateInlineBlockContent(
      resource.kind,
      content,
      displaySrc,
    );
    if (closingError !== undefined) {
      return { success: false, message: closingError };
    }
    resolvedInline.push({ kind: resource.kind, content });
  }
  const groups = groupLynxXMLResources(resolvedInline);

  // All remaining resources are inline. Keep empty sections distinct from absent ones.
  const scripts = (thread: 'main' | 'background') =>
    mergeLynxXMLScripts(groups[thread].map(block => block.content));
  const sections: string[] = [];
  if (doc.page && preservePage) {
    sections.push('  ' + source.slice(doc.page.offset, doc.page.endOffset));
  }
  if (groups.style.length > 0) {
    const css = groups.style.map(block => block.content).join('\n');
    if (mergeResources && CLOSING_STYLE_PATTERN.test(css)) {
      return {
        success: false,
        message:
          'Cannot merge style resources: merged output contains \'</style>\' closing sequence',
      };
    }
    sections.push(`  <style>${css}</style>`);
  }
  if (createPage !== undefined || groups.main.length > 0) {
    const prefix = createPage === undefined ? '' : `\n    ${createPage}\n`;
    const main = groups.main.length > 0 ? scripts('main') : '  ';
    const mainContent = `${prefix}${main}`;
    if (mergeResources && CLOSING_SCRIPT_PATTERN.test(mainContent)) {
      return {
        success: false,
        message:
          'Cannot merge main script resources: merged output contains \'</script>\' closing sequence',
      };
    }
    sections.push(`  <script thread="main">${mainContent}</script>`);
  }
  if (groups.background.length > 0) {
    const backgroundContent = scripts('background');
    if (mergeResources && CLOSING_SCRIPT_PATTERN.test(backgroundContent)) {
      return {
        success: false,
        message:
          'Cannot merge background script resources: merged output contains \'</script>\' closing sequence',
      };
    }
    sections.push(
      `  <script thread="background">${backgroundContent}</script>`,
    );
  }
  const config = doc.config
    ? ` config='${JSON.stringify(doc.config).replaceAll('\'', '\\u0027')}'`
    : '';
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
