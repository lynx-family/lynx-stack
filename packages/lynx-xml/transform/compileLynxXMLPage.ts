// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { lowerLynxXMLPage } from './lowerLynxXMLPage.js';
import { parseLynxXML } from '../parser/index.js';

const expressionContinuationKeyword =
  /^(?:in|instanceof)(?![\p{ID_Continue}$])/u;
const expressionContinuationChars = new Set([
  '.',
  '[',
  '(',
  '`',
  '?',
  '+',
  '-',
  '*',
  '/',
  '%',
  '&',
  '|',
  '^',
  '=',
  '!',
  '<',
  '>',
  ',',
  ':',
]);

function isLineTerminator(ch: string): boolean {
  return ch === '\n' || ch === '\r' || ch === '\u2028' || ch === '\u2029';
}

function skipJsTrivia(
  source: string,
  start: number,
): { pos: number; sawLineTerminator: boolean; unterminated: boolean } {
  let pos = start;
  let sawLineTerminator = false;
  while (pos < source.length) {
    const ch = source[pos]!;
    if (isLineTerminator(ch)) {
      sawLineTerminator = true;
      pos++;
      continue;
    }
    if (/\s/u.test(ch)) {
      pos++;
      continue;
    }
    if (ch === '/' && source[pos + 1] === '/') {
      pos += 2;
      while (pos < source.length && !isLineTerminator(source[pos]!)) {
        pos++;
      }
      continue;
    }
    if (ch === '/' && source[pos + 1] === '*') {
      const end = source.indexOf('*/', pos + 2);
      if (end === -1) {
        return { pos, sawLineTerminator, unterminated: true };
      }
      for (let i = pos + 2; i < end; i++) {
        if (isLineTerminator(source[i]!)) {
          sawLineTerminator = true;
          break;
        }
      }
      pos = end + 2;
      continue;
    }
    break;
  }
  return { pos, sawLineTerminator, unterminated: false };
}

function scanStringLiteral(source: string, start: number): number {
  const quote = source[start];
  if (quote !== '"' && quote !== '\'') return -1;
  let pos = start + 1;
  while (pos < source.length) {
    const ch = source[pos]!;
    if (ch === '\\') {
      pos++;
      if (pos >= source.length) return -1;
      if (source[pos] === '\r' && source[pos + 1] === '\n') {
        pos += 2;
      } else {
        pos++;
      }
      continue;
    }
    if (ch === quote) {
      return pos + 1;
    }
    if (ch === '\n' || ch === '\r') {
      return -1;
    }
    pos++;
  }
  return -1;
}

/**
 * Finds the end offset of any leading ECMAScript Directive Prologue so
 * generated page-creation code is inserted without disabling strict mode.
 */
function findDirectivePrologueEnd(script: string): number {
  let pos = 0;
  let directiveEnd = 0;
  for (;;) {
    const lead = skipJsTrivia(script, pos);
    if (lead.unterminated || lead.pos >= script.length) break;
    const strEnd = scanStringLiteral(script, lead.pos);
    if (strEnd === -1) break;
    const after = skipJsTrivia(script, strEnd);
    if (after.unterminated) break;
    if (after.pos < script.length && script[after.pos] === ';') {
      directiveEnd = after.pos + 1;
      pos = directiveEnd;
      continue;
    }
    if (after.pos === script.length) {
      directiveEnd = strEnd;
      break;
    }
    if (!after.sawLineTerminator) {
      break;
    }
    const nextChar = script[after.pos]!;
    const isPrefixUpdate = (nextChar === '+' && script[after.pos + 1] === '+')
      || (nextChar === '-' && script[after.pos + 1] === '-');
    if (
      !isPrefixUpdate
      && (expressionContinuationChars.has(nextChar)
        || expressionContinuationKeyword.test(script.slice(after.pos)))
    ) {
      break;
    }
    directiveEnd = strEnd;
    pos = after.pos;
  }
  return directiveEnd;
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
  const mainScript = (() => {
    if (doc.mainThreadScript === undefined) {
      return `\n    ${createPage}\n  `;
    }
    const directiveEnd = findDirectivePrologueEnd(doc.mainThreadScript);
    if (directiveEnd === 0) {
      return `\n    ${createPage}\n${doc.mainThreadScript}`;
    }
    const rest = doc.mainThreadScript.slice(directiveEnd);
    const separator = rest.length === 0
        || rest.startsWith('\n')
        || rest.startsWith('\r')
      ? ''
      : '\n';
    return `${
      doc.mainThreadScript.slice(0, directiveEnd)
    }\n    ${createPage}${separator}${rest}`;
  })();
  const sections = [`  <script thread="main">${mainScript}</script>`];
  if (doc.backgroundThreadScript !== undefined) {
    sections.push(
      `  <script thread="background">${doc.backgroundThreadScript}</script>`,
    );
  }
  if (doc.style !== undefined) {
    sections.push(`  <style>${doc.style}</style>`);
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
