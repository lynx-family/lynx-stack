// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { parse } from 'acorn';
import { simple } from 'acorn-walk';
import { analyze } from 'eslint-scope';

import backgroundRuntime from '@lynx-js/lynx-runtime/iife/bts?raw';
import mainRuntime from '@lynx-js/lynx-runtime/iife/mts?raw';
import runtimePackage from '@lynx-js/lynx-runtime/package.json' with {
  type: 'json',
};
import { parseLynxXML, validateLynxXMLPage } from '@lynx-js/lynx-xml/parser';
import type { LynxXMLElementNode } from '@lynx-js/lynx-xml/parser';

import { extractLynxXmlArtifact } from './output.js';
import { generatePresetStyles, validateStylePreset } from './style-preset.js';
import type { LynxXmlStylePreset } from './style-preset.js';

/** Options for assembling a model-authored Lynx XML document. */
export interface AssembleLynxXmlArtifactOptions {
  /**
   * Inject referenced utility classes before authored CSS.
   * @defaultValue false
   */
  stylePreset?: LynxXmlStylePreset | false | undefined;
}

function runtimeSource(thread: 'main' | 'background'): string {
  const entry = thread === 'main' ? 'mts' : 'bts';
  return `
// BEGIN @lynx-js/lynx-runtime iife/${entry} (${runtimePackage.version})
${thread === 'main' ? mainRuntime : backgroundRuntime}
// END @lynx-js/lynx-runtime iife/${entry}
`;
}

function addClasses(names: Set<string>, value: string): void {
  for (const name of value.split(/\s+/u)) {
    if (name) names.add(name);
  }
}

function inspectPage(page: LynxXMLElementNode, classes: Set<string>): void {
  const ids = new Set<string>();
  function visit(node: LynxXMLElementNode, depth: number): void {
    if (depth > 64) throw new Error('Page nesting exceeds 64 levels');
    for (const attr of node.attributes) {
      const name = attr.name.toLowerCase();
      if (name === 'class') addClasses(classes, attr.value);
      if (name === 'id') {
        if (ids.has(attr.value)) {
          throw new Error(`Duplicate XML id: ${attr.value}`);
        }
        ids.add(attr.value);
      }
    }
    for (const child of node.children) {
      if (child.type === 'element') visit(child, depth + 1);
    }
  }
  visit(page, 0);
  // Check static <page> constraints (text parents, attributes, etc.) before delivery.
  const result = validateLynxXMLPage(page);
  if (!result.success) throw new Error(result.message);
}

function assembleScript(
  script: string,
  thread: 'main' | 'background',
  styleOnly: boolean,
  classes: Set<string>,
): string {
  // Leave standalone background scripts alone unless they use the runtime.
  if (
    thread === 'background' && (styleOnly || !script.includes('LynxRuntime'))
  ) {
    return script;
  }
  const ast = parse(script, { ecmaVersion: 2022, ranges: true });
  if (thread === 'main') {
    simple(ast, {
      Literal(node) {
        if (typeof node.value === 'string') addClasses(classes, node.value);
      },
      TemplateElement(node) {
        addClasses(classes, node.value.cooked ?? '');
      },
      CallExpression({ callee }) {
        if (styleOnly) return;
        if (callee.type === 'Identifier') {
          if (callee.name === '__CreatePage') {
            throw new Error('The runtime creates the declared <page>');
          }
          if (callee.name === '__FlushElementTree') {
            throw new Error('Use LynxRuntime.flushElementTree()');
          }
        }
        if (
          callee.type !== 'MemberExpression'
          || callee.object.type !== 'Identifier'
        ) return;
        const method = callee.computed
          ? (callee.property.type === 'Literal'
            ? callee.property.value
            : undefined)
          : (callee.property.type === 'Identifier'
            ? callee.property.name
            : undefined);
        if (
          callee.object.name === 'lynx'
          && (method === 'getEngine' || method === 'getNative')
        ) {
          throw new Error('Use LynxRuntime for host lifecycle events');
        }
      },
    });
  }
  if (styleOnly || ast.body.length === 0) return script;

  const scopes = analyze(ast, { ecmaVersion: 2022, sourceType: 'script' });
  if (scopes.scopes.some(scope => scope.set.has('LynxRuntime'))) {
    throw new Error(
      'LynxRuntime is supplied by GenUI and must not be shadowed',
    );
  }
  if (
    !scopes.globalScope?.through.some(reference =>
      reference.identifier.name === 'LynxRuntime'
    )
  ) {
    if (thread === 'background') return script;
    throw new Error('Register LynxRuntime.onRenderPage() in the main script');
  }

  // Keep directive prologues (including "use strict" without a semicolon) intact.
  let offset = 0;
  for (const statement of ast.body) {
    if (!('directive' in statement)) break;
    offset = statement.end;
  }
  return script.slice(0, offset) + runtimeSource(thread) + script.slice(offset);
}

/** Inject preset CSS without changing the document's scripts or page markup. */
export function applyLynxXmlStylePreset(
  source: string,
  stylePreset: LynxXmlStylePreset = 'default',
): string {
  return assemble(source, { stylePreset }, 'styles');
}

/** Preserve declarative page markup and inline LynxRuntime and optional styles without executing scripts. */
export function assembleLynxXmlArtifact(
  source: string,
  options: AssembleLynxXmlArtifactOptions = {},
): { text: string } {
  return { text: assemble(source, options, 'page') };
}

function assemble(
  source: string,
  options: AssembleLynxXmlArtifactOptions,
  mode: 'styles' | 'page',
): string {
  validateStylePreset(options.stylePreset);
  const xml = extractLynxXmlArtifact(source);
  // Merge authored styles in source order. Skip comments and entire raw scripts,
  // including any strings that look like markup.
  const blocks =
    /<!--[\s\S]*?-->|<script\b[^>]*>[\s\S]*?<\/script>|<style\s*>([\s\S]*?)<\/style>/gu;
  const styles = [...xml.matchAll(blocks)].flatMap(match =>
    match[1] === undefined ? [] : [match[1]]
  );
  let firstStyle = true;
  const merged = styles.length < 2
    ? xml
    : xml.replace(blocks, (block: string, style?: string) => {
      if (style === undefined) return block;
      if (!firstStyle) return '';
      firstStyle = false;
      return `<style>${styles.join('\n')}</style>`;
    });
  const markupLength = merged.replace(blocks, '').length;
  if (markupLength > 100_000) {
    throw new Error('Page markup exceeds 100000 characters');
  }
  const doc = parseLynxXML(merged);
  if (!doc.success) throw new Error(doc.error.formattedMessage);
  if (!doc.page && mode === 'page') {
    throw new Error('Expected one <page> directly inside <lynx>');
  }
  const classes = new Set<string>();
  if (doc.page) {
    inspectPage(doc.page, classes);
  }
  const scripts = new Map<string, string>();
  for (const thread of ['main', 'background'] as const) {
    const original = thread === 'main'
      ? doc.mainThreadScript
      : doc.backgroundThreadScript;
    if (original === undefined) continue;
    const script = assembleScript(original, thread, mode === 'styles', classes);
    if (script !== original) scripts.set(thread, script);
  }
  const css = options.stylePreset ? generatePresetStyles(classes) : '';
  let text = merged.replace(blocks, (block: string, style?: string) => {
    if (style !== undefined && css) return `<style>${css}\n${style}</style>`;
    const thread = /^<script\s+thread\s*=\s*["'](main|background)["']/u.exec(
      block,
    )?.[1];
    if (thread && scripts.has(thread)) {
      return `<script thread="${thread}">${scripts.get(thread)}</script>`;
    }
    return block;
  });
  if (css && doc.style === undefined) {
    const insertAt = findRootOpenTagEnd(text);
    text = `${text.slice(0, insertAt)}\n<style>\n${css}\n</style>${
      text.slice(insertAt)
    }`;
  }
  return text;
}

function findRootOpenTagEnd(xml: string): number {
  let pos = xml.startsWith('\uFEFF') ? 1 : 0;
  for (;;) {
    while (pos < xml.length && /[\t\n\f\r ]/u.test(xml[pos]!)) pos++;
    if (xml.startsWith('<!--', pos)) {
      const end = xml.indexOf('-->', pos + 4);
      if (end === -1) break;
      pos = end + 3;
      continue;
    }
    if (xml.startsWith('<!doctype lynx>', pos)) {
      pos += '<!doctype lynx>'.length;
      continue;
    }
    break;
  }
  let quote: string | undefined;
  for (let i = pos + '<lynx'.length; i < xml.length; i++) {
    const ch = xml[i]!;
    if (quote !== undefined) {
      if (ch === quote) quote = undefined;
    } else if (ch === '"' || ch === '\'') {
      quote = ch;
    } else if (ch === '>') {
      return i + 1;
    }
  }
  throw new Error('Expected validated <lynx> opening tag');
}
