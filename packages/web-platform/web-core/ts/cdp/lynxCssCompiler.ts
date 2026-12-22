// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type * as CSSSerializer from '@lynx-js/css-serializer';

import type * as ClientWasm from '../../binary/client/client.js';
import {
  CDPProtocolError,
  type CSSProperty,
  type CSSRule,
  type CSSStyle,
  type SelectorValue,
  type SourceRange,
  type StyleSheetOrigin,
} from './types.js';

/**
 * Unit transformation flags mirrored from `<lynx-view>` attributes.
 */
export interface LynxCssTransformFlags {
  transformVW: boolean;
  transformVH: boolean;
  transformREM: boolean;
  transformSP: boolean;
}

/**
 * Options for compiling authored Lynx CSS into Web CSS via the client WASM
 * style pipeline.
 */
export interface CompileLynxStyleSheetOptions {
  enableCSSSelector?: boolean;
  entryName?: string;
  isInspectorStyleSheet?: boolean;
  transformVW?: boolean;
  transformVH?: boolean;
  transformREM?: boolean;
  transformSP?: boolean;
}

/**
 * Compiled Web CSS output produced from authored Lynx CSS.
 */
export interface CompiledLynxStyleSheet {
  styleContent: string;
  fontFaceContent: string;
}

/**
 * Single parsed selector with its authored 0-based range and matching Web CSS
 * selector text.
 */
export interface ParsedSelectorEntry {
  text: string;
  range: SourceRange;
  transformedSelector: string;
}

/**
 * Parsed top-level stylesheet rule tracked by `CSSDomain`.
 */
export interface ParsedStyleSheetRule {
  cdpRule: CSSRule;
  selectors: ParsedSelectorEntry[];
  /** Character offset in `sourceText` immediately after `{`. */
  blockInnerStartOffset: number;
  /** Character offset in `sourceText` immediately before `}`. */
  blockInnerEndOffset: number;
}

/**
 * Options for parsing stylesheet rules into CDP structures.
 */
export interface ParseStyleSheetRulesOptions {
  sourceMode: 'lynx-source' | 'decoded-web-css';
  entryName?: string;
  isInspectorStyleSheet?: boolean;
}

let cssSerializerPromise: Promise<typeof CSSSerializer> | undefined;
let clientWasmPromise: Promise<typeof ClientWasm> | undefined;

/**
 * Lazily loads `@lynx-js/css-serializer` on first CSS text operation so
 * importing `@lynx-js/web-core/cdp` for non-CSS domains incurs zero parser cost.
 */
export function loadCssSerializer(): Promise<typeof CSSSerializer> {
  if (!cssSerializerPromise) {
    cssSerializerPromise = import('@lynx-js/css-serializer').catch((err) => {
      cssSerializerPromise = undefined;
      throw err;
    });
  }
  return cssSerializerPromise;
}

/**
 * Lazily loads the client WASM runtime instance (reusing the existing client
 * binary rather than pulling in the Node-only encoder WASM).
 */
export function loadClientWasm(): Promise<typeof ClientWasm> {
  if (!clientWasmPromise) {
    clientWasmPromise = import('../client/wasm.js')
      .then((mod) => mod.wasmInstance)
      .catch((err) => {
        clientWasmPromise = undefined;
        throw err;
      });
  }
  return clientWasmPromise;
}

/**
 * Reads the `<lynx-view>` unit transformation attributes.
 */
export function getLynxViewTransformFlags(
  lynxView: HTMLElement,
): LynxCssTransformFlags {
  const readFlag = (attr: string): boolean => {
    if (!lynxView.hasAttribute(attr)) {
      return false;
    }
    return lynxView.getAttribute(attr) !== 'false';
  };
  return {
    transformVW: readFlag('transform-vw'),
    transformVH: readFlag('transform-vh'),
    transformREM: readFlag('transform-rem'),
    transformSP: readFlag('transform-sp'),
  };
}

class LineIndex {
  readonly #text: string;
  readonly #lineStarts: number[];

  constructor(text: string) {
    this.#text = text;
    const starts: number[] = [0];
    for (let i = 0; i < text.length; i++) {
      if (text.charCodeAt(i) === 10 /* '\n' */) {
        starts.push(i + 1);
      }
    }
    this.#lineStarts = starts;
  }

  offsetToLineColumn(offset: number): { line: number; column: number } {
    const clamped = Math.max(0, Math.min(offset, this.#text.length));
    let low = 0;
    let high = this.#lineStarts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >>> 1;
      if (this.#lineStarts[mid]! <= clamped) {
        low = mid;
      } else {
        high = mid - 1;
      }
    }
    return {
      line: low,
      column: clamped - this.#lineStarts[low]!,
    };
  }

  lineColumnToOffset(line: number, column: number): number {
    if (
      !Number.isInteger(line)
      || !Number.isInteger(column)
      || line < 0
      || column < 0
      || line >= this.#lineStarts.length
    ) {
      throw new CDPProtocolError('SourceRange out of bounds', -32602);
    }
    const lineStart = this.#lineStarts[line]!;
    const maxCol = line < this.#lineStarts.length - 1
      ? this.#lineStarts[line + 1]! - 1 - lineStart
      : this.#text.length - lineStart;
    if (column > maxCol) {
      throw new CDPProtocolError('SourceRange out of bounds', -32602);
    }
    return lineStart + column;
  }

  offsetsToRange(startOffset: number, endOffset: number): SourceRange {
    const start = this.offsetToLineColumn(startOffset);
    const end = this.offsetToLineColumn(endOffset);
    return {
      startLine: start.line,
      startColumn: start.column,
      endLine: end.line,
      endColumn: end.column,
    };
  }
}

/**
 * Converts a 0-based UTF-16 character offset into a 0-based `{ line, column }`.
 */
export function offsetToLineColumn(
  text: string,
  offset: number,
): { line: number; column: number } {
  return new LineIndex(text).offsetToLineColumn(offset);
}

/**
 * Converts a 0-based `{ line, column }` into a UTF-16 character offset,
 * throwing `CDPProtocolError(-32602)` if out of bounds.
 */
export function lineColumnToOffset(
  text: string,
  line: number,
  column: number,
): number {
  return new LineIndex(text).lineColumnToOffset(line, column);
}

/**
 * Validates a 0-based `SourceRange` against `text` and returns its character
 * `[startOffset, endOffset]` bounds.
 */
export function validateSourceRange(
  text: string,
  range: SourceRange,
): { startOffset: number; endOffset: number } {
  if (!range || typeof range !== 'object') {
    throw new CDPProtocolError('Invalid SourceRange', -32602);
  }
  const index = new LineIndex(text);
  const startOffset = index.lineColumnToOffset(
    range.startLine,
    range.startColumn,
  );
  const endOffset = index.lineColumnToOffset(range.endLine, range.endColumn);
  if (startOffset > endOffset) {
    throw new CDPProtocolError(
      'SourceRange start must not exceed end',
      -32602,
    );
  }
  return { startOffset, endOffset };
}

/**
 * Splices `replacement` into `text` at the given 0-based `SourceRange`.
 */
export function spliceSourceRange(
  text: string,
  range: SourceRange,
  replacement: string,
): string {
  const { startOffset, endOffset } = validateSourceRange(text, range);
  return text.slice(0, startOffset) + replacement + text.slice(endOffset);
}

function restoreCSSVarPlaceholders(
  value: string,
  defaultValueMap?: Record<string, string>,
): string {
  return value.replace(/\{\{(--[^}]+)\}\}/g, (_match, varName: string) => {
    const fallback = defaultValueMap
        && Object.prototype.hasOwnProperty.call(defaultValueMap, varName)
      ? defaultValueMap[varName]
      : undefined;
    return fallback
      ? `var(${varName}, ${
        restoreCSSVarPlaceholders(fallback, defaultValueMap)
      })`
      : `var(${varName})`;
  });
}

function restoreCSSVarValue(decl: CSSSerializer.Declaration): string {
  const isCSSVarDecl = 'type' in decl && decl.type === 'css_var';
  return restoreCSSVarPlaceholders(
    decl.value,
    isCSSVarDecl ? decl.defaultValueMap : undefined,
  );
}

function stripUnrepresentable(
  nodes: CSSSerializer.LynxStyleNode[],
): CSSSerializer.LynxStyleNode[] {
  return nodes.filter((node) => {
    if (
      node.type === 'MediaRule'
      || node.type === 'SupportsRule'
      || node.type === 'LayerRule'
    ) {
      return false;
    }
    if (node.type === 'ImportRule') {
      const href = node.href.startsWith('/') ? node.href.slice(1) : node.href;
      if (href.trim() === '' || Number.isNaN(Number(href))) {
        return false;
      }
    }
    return true;
  });
}

const INSPECTOR_ENTRY_SCOPE_TOKEN = ':not([l-e-name])';

/**
 * Removes `:not([l-e-name])` scoping tokens emitted by `StyleInfoDecoder` when
 * compiling inspector stylesheets, skipping any quoted string literals.
 */
function stripInspectorEntryScope(css: string): string {
  if (!css.includes(INSPECTOR_ENTRY_SCOPE_TOKEN)) {
    return css;
  }
  let result = '';
  let quote = '';
  let i = 0;
  const tokenLen = INSPECTOR_ENTRY_SCOPE_TOKEN.length;
  while (i < css.length) {
    const ch = css[i]!;
    if (quote) {
      result += ch;
      if (ch === '\\' && i + 1 < css.length) {
        result += css[i + 1]!;
        i += 2;
        continue;
      }
      if (ch === quote) {
        quote = '';
      }
      i += 1;
      continue;
    }
    if (ch === '"' || ch === '\'') {
      quote = ch;
      result += ch;
      i += 1;
      continue;
    }
    if (css.startsWith(INSPECTOR_ENTRY_SCOPE_TOKEN, i)) {
      i += tokenLen;
      continue;
    }
    result += ch;
    i += 1;
  }
  return result;
}

function buildWasmSelector(
  wasm: typeof ClientWasm,
  CSS: typeof CSSSerializer,
  selectorNode: CSSSerializer.csstree.Selector,
): ClientWasm.Selector {
  const selector = new wasm.Selector();
  for (const child of selectorNode.children.toArray()) {
    if (child.type === 'AttributeSelector') {
      const generated = CSS.csstree.generate(child);
      const inner = generated.startsWith('[') && generated.endsWith(']')
        ? generated.slice(1, -1)
        : generated;
      selector.push_one_selector_section('AttributeSelector', inner);
      continue;
    }
    if (child.type === 'PseudoClassSelector') {
      selector.push_one_selector_section(
        'PseudoClassSelector',
        CSS.csstree.generate(child).slice(1),
      );
      continue;
    }
    if (child.type === 'PseudoElementSelector') {
      selector.push_one_selector_section(
        'PseudoElementSelector',
        CSS.csstree.generate(child).replace(/^::?/, ''),
      );
      continue;
    }
    if (child.type === 'Combinator') {
      selector.push_one_selector_section('Combinator', child.name);
      continue;
    }
    if (child.type === 'WhiteSpace') {
      selector.push_one_selector_section('Combinator', ' ');
      continue;
    }
    if (
      child.type === 'ClassSelector'
      || child.type === 'IdSelector'
      || child.type === 'TypeSelector'
    ) {
      selector.push_one_selector_section(child.type, child.name);
      continue;
    }
    selector.push_one_selector_section(
      'UnknownText',
      CSS.csstree.generate(child),
    );
  }
  return selector;
}

function parseSelectorListWithCssTree(
  CSS: typeof CSSSerializer,
  selectorText: string,
): CSSSerializer.csstree.Selector[] | null {
  try {
    const ast = CSS.csstree.parse(
      `${selectorText}{ --mocked-declaration:1; }`,
    ) as CSSSerializer.csstree.StyleSheet;
    const firstNode = ast.children.first;
    if (
      !firstNode
      || firstNode.type !== 'Rule'
      || firstNode.prelude.type !== 'SelectorList'
    ) {
      return null;
    }
    const selectors: CSSSerializer.csstree.Selector[] = [];
    for (const child of firstNode.prelude.children.toArray()) {
      if (child.type === 'Selector') {
        selectors.push(child);
      }
    }
    return selectors.length > 0 ? selectors : null;
  } catch {
    return null;
  }
}

/**
 * Compiles authored Lynx CSS through the LynxXML-compatible pipeline
 * (`@lynx-js/css-serializer` -> `RawStyleInfo` -> client WASM
 * `encode_legacy_json_generated_raw_style_info`).
 */
export async function compileLynxStyleSheet(
  sourceText: string,
  options: CompileLynxStyleSheetOptions = {},
): Promise<CompiledLynxStyleSheet> {
  if (!sourceText.trim()) {
    return { styleContent: '', fontFaceContent: '' };
  }

  const [CSS, wasm] = await Promise.all([
    loadCssSerializer(),
    loadClientWasm(),
  ]);

  let parsedNodes: CSSSerializer.LynxStyleNode[];
  try {
    parsedNodes = stripUnrepresentable(CSS.parse(sourceText).root);
  } catch {
    return { styleContent: '', fontFaceContent: '' };
  }

  const rawStyleInfo = new wasm.RawStyleInfo();
  const cssId = 0;

  for (const node of parsedNodes) {
    if (node.type === 'ImportRule') {
      const href = node.href.startsWith('/') ? node.href.slice(1) : node.href;
      const importCssId = Number(href);
      if (!Number.isNaN(importCssId)) {
        rawStyleInfo.append_import(cssId, importCssId);
      }
    } else if (node.type === 'KeyframesRule') {
      const rule = new wasm.Rule('KeyframesRule');
      const keyframeNamePrelude = new wasm.RulePrelude();
      const keyframeNameSelector = new wasm.Selector();
      keyframeNameSelector.push_one_selector_section(
        'UnknownText',
        node.name.value,
      );
      keyframeNamePrelude.push_selector(keyframeNameSelector);
      rule.set_prelude(keyframeNamePrelude);

      for (const keyframesStyle of node.styles) {
        const childRule = new wasm.Rule('StyleRule');
        const prelude = new wasm.RulePrelude();
        const selector = new wasm.Selector();
        selector.push_one_selector_section(
          'UnknownText',
          keyframesStyle.keyText.value,
        );
        prelude.push_selector(selector);
        childRule.set_prelude(prelude);

        for (
          const [key, value] of Object.entries(keyframesStyle.variables ?? {})
        ) {
          childRule.push_declaration(key, value);
        }
        for (const decl of keyframesStyle.style) {
          childRule.push_declaration(decl.name, restoreCSSVarValue(decl));
        }
        rule.push_rule_children(childRule);
      }
      rawStyleInfo.push_rule(cssId, rule);
    } else if (node.type === 'FontFaceRule') {
      const rule = new wasm.Rule('FontFaceRule');
      for (const decl of node.style) {
        rule.push_declaration(decl.name, restoreCSSVarValue(decl));
      }
      rawStyleInfo.push_rule(cssId, rule);
    } else if (node.type === 'StyleRule') {
      const selectorNodes = parseSelectorListWithCssTree(
        CSS,
        node.selectorText.value,
      );
      if (!selectorNodes) {
        continue;
      }

      const rule = new wasm.Rule('StyleRule');
      const prelude = new wasm.RulePrelude();
      let pushedCount = 0;

      for (const selectorNode of selectorNodes) {
        try {
          const wasmSelector = buildWasmSelector(wasm, CSS, selectorNode);
          prelude.push_selector(wasmSelector);
          pushedCount += 1;
        } catch {
          // Skip malformed selector section without crashing the stylesheet.
        }
      }

      if (pushedCount === 0) {
        prelude.free();
        rule.free();
        continue;
      }

      rule.set_prelude(prelude);

      for (const decl of node.style) {
        rule.push_declaration(decl.name, restoreCSSVarValue(decl));
      }
      for (const [name, value] of Object.entries(node.variables)) {
        rule.push_declaration(name, value);
      }

      rawStyleInfo.push_rule(cssId, rule);
    }
  }

  const isInspector = Boolean(options.isInspectorStyleSheet);
  const decoded = wasm.decode_legacy_json_style_sheet(
    rawStyleInfo,
    options.enableCSSSelector ?? true,
    isInspector ? undefined : options.entryName,
    options.transformVW ?? false,
    options.transformVH ?? false,
    options.transformREM ?? false,
    options.transformSP ?? false,
  );

  let styleContent = decoded.styleContent;
  const fontFaceContent = decoded.fontFaceContent;

  if (isInspector) {
    styleContent = stripInspectorEntryScope(styleContent);
  }

  return { styleContent, fontFaceContent };
}

/**
 * Transforms a Lynx CSS declaration string (inline style or single edited
 * declaration block) into Web CSS using the client WASM inline transformer.
 */
export async function transformLynxInlineStyle(
  declText: string,
  flags: LynxCssTransformFlags,
  doc?: Document,
): Promise<string> {
  if (!declText.trim()) {
    return '';
  }
  const wasm = await loadClientWasm();
  const targetDoc = doc ?? document;
  const scratch = targetDoc.createElement('div');
  const changed = wasm.set_inline_styles_in_str(
    scratch,
    declText,
    flags.transformVW,
    flags.transformVH,
    flags.transformREM,
    flags.transformSP,
  );
  if (!changed) {
    return declText;
  }
  return scratch.getAttribute('style') ?? declText;
}

/**
 * Batch-transforms individual authored Lynx selectors into their corresponding
 * Web CSS selectors in a single client WASM pass.
 */
async function transformLynxSelectorsBatch(
  rawSelectors: string[],
  options: { entryName?: string; isInspectorStyleSheet?: boolean },
): Promise<string[]> {
  if (rawSelectors.length === 0) {
    return [];
  }

  const [CSS, wasm] = await Promise.all([
    loadCssSerializer(),
    loadClientWasm(),
  ]);

  const results = rawSelectors.slice();
  const rawStyleInfo = new wasm.RawStyleInfo();
  const mappedIndices: number[] = [];

  for (let i = 0; i < rawSelectors.length; i++) {
    const raw = rawSelectors[i]!;
    const parsed = parseSelectorListWithCssTree(CSS, raw);
    if (!parsed || parsed.length !== 1) {
      continue;
    }
    try {
      const wasmSelector = buildWasmSelector(wasm, CSS, parsed[0]!);
      const prelude = new wasm.RulePrelude();
      prelude.push_selector(wasmSelector);
      const rule = new wasm.Rule('StyleRule');
      rule.set_prelude(prelude);
      rawStyleInfo.push_rule(0, rule);
      mappedIndices.push(i);
    } catch {
      // Leave raw selector unchanged on parse failure.
    }
  }

  if (mappedIndices.length === 0) {
    rawStyleInfo.free();
    return results;
  }

  const isInspector = Boolean(options.isInspectorStyleSheet);
  const decoded = wasm.decode_legacy_json_style_sheet(
    rawStyleInfo,
    true,
    isInspector ? undefined : options.entryName,
    false,
    false,
    false,
    false,
  );
  const compiled = decoded.styleContent;

  try {
    const compiledAst = CSS.csstree.parse(compiled, {
      parseValue: false,
      parseRulePrelude: false,
      parseAtrulePrelude: false,
      parseCustomProperty: false,
      positions: false,
    }) as CSSSerializer.csstree.StyleSheet;
    let outIdx = 0;
    for (const child of compiledAst.children.toArray()) {
      if (child.type !== 'Rule' || outIdx >= mappedIndices.length) {
        continue;
      }
      const rawPrelude = child.prelude.type === 'Raw'
        ? child.prelude.value
        : CSS.csstree.generate(child.prelude);
      const transformed = isInspector
        ? stripInspectorEntryScope(rawPrelude).trim()
        : rawPrelude.trim();
      results[mappedIndices[outIdx]!] = transformed;
      outIdx += 1;
    }
  } catch {
    // Keep original fallback selectors if compiled output cannot be re-parsed.
  }

  return results;
}

interface CommentRecord {
  value: string;
  startOffset: number;
  endOffset: number;
}

interface PositionedProperty {
  startOffset: number;
  property: CSSProperty;
}

const DISABLED_DECL_REGEX =
  /^\s*(--[a-zA-Z0-9_-]+|-?[a-zA-Z][a-zA-Z0-9-]*)\s*:\s*([^;{}]+?)(?:\s*(!important))?\s*;?\s*$/;

function parseDisabledCommentProperty(
  sourceText: string,
  comment: CommentRecord,
  lineIndex: LineIndex,
): PositionedProperty | null {
  const match = DISABLED_DECL_REGEX.exec(comment.value);
  if (!match) {
    return null;
  }
  const name = match[1]!;
  const value = match[2]!.trim();
  if (!value) {
    return null;
  }
  const important = Boolean(match[3]);
  return {
    startOffset: comment.startOffset,
    property: {
      name,
      value,
      important,
      text: sourceText.slice(comment.startOffset, comment.endOffset),
      parsedOk: true,
      disabled: true,
      range: lineIndex.offsetsToRange(comment.startOffset, comment.endOffset),
    },
  };
}

function extractDeclarationsFromList(
  sourceText: string,
  children: CSSSerializer.csstree.CssNode[],
  comments: CommentRecord[],
  blockStartOffset: number,
  blockEndOffset: number,
  lineIndex: LineIndex,
): CSSProperty[] {
  const positioned: PositionedProperty[] = [];

  for (const child of children) {
    if (child.type !== 'Declaration' || !child.loc) {
      continue;
    }
    const startOffset = child.loc.start.offset;
    let endOffset = child.loc.end.offset;

    // For custom properties (`--foo: 10px\n`), css-tree includes trailing
    // whitespace/newlines inside `decl.loc.end.offset`. Trim trailing spaces
    // before checking for a following semicolon.
    let trimmedEnd = endOffset;
    while (
      trimmedEnd > startOffset
      && /\s/.test(sourceText[trimmedEnd - 1]!)
    ) {
      trimmedEnd -= 1;
    }
    if (sourceText[endOffset] === ';') {
      endOffset += 1;
    } else if (sourceText[trimmedEnd] === ';') {
      endOffset = trimmedEnd + 1;
    } else {
      endOffset = trimmedEnd;
    }

    const rawValue = child.value.loc
      ? sourceText.slice(
        child.value.loc.start.offset,
        child.value.loc.end.offset,
      )
        .trim()
      : '';

    positioned.push({
      startOffset,
      property: {
        name: child.property,
        value: rawValue,
        important: Boolean(child.important),
        text: sourceText.slice(startOffset, endOffset),
        parsedOk: true,
        disabled: false,
        range: lineIndex.offsetsToRange(startOffset, endOffset),
      },
    });
  }

  for (const comment of comments) {
    if (
      comment.startOffset < blockStartOffset
      || comment.endOffset > blockEndOffset
    ) {
      continue;
    }
    const disabledProp = parseDisabledCommentProperty(
      sourceText,
      comment,
      lineIndex,
    );
    if (disabledProp) {
      positioned.push(disabledProp);
    }
  }

  positioned.sort((a, b) => a.startOffset - b.startOffset);
  return positioned.map((entry) => entry.property);
}

/**
 * Parses top-level style rules from `sourceText` into CDP `CSSRule` objects
 * with 0-based `SourceRange`s and per-selector matching Web CSS selectors.
 */
export async function parseStyleSheetRules(
  sourceText: string,
  styleSheetId: string,
  origin: StyleSheetOrigin,
  options: ParseStyleSheetRulesOptions = { sourceMode: 'decoded-web-css' },
): Promise<ParsedStyleSheetRule[]> {
  if (!sourceText.trim()) {
    return [];
  }

  const CSS = await loadCssSerializer();
  const lineIndex = new LineIndex(sourceText);
  const comments: CommentRecord[] = [];

  let ast: CSSSerializer.csstree.StyleSheet;
  try {
    ast = CSS.csstree.parse(sourceText, {
      positions: true,
      parseValue: false,
      parseCustomProperty: false,
      onComment(
        value: string,
        loc: CSSSerializer.csstree.CssLocation,
      ) {
        comments.push({
          value,
          startOffset: loc.start.offset,
          endOffset: loc.end.offset,
        });
      },
    }) as CSSSerializer.csstree.StyleSheet;
  } catch {
    return [];
  }

  const parsedRules: ParsedStyleSheetRule[] = [];
  const allRawSelectors: string[] = [];
  const selectorBackrefs: ParsedSelectorEntry[] = [];

  for (const node of ast.children.toArray()) {
    if (node.type !== 'Rule' || !node.block?.loc || !node.prelude?.loc) {
      continue;
    }

    const selectorEntries: ParsedSelectorEntry[] = [];
    const selectorValues: SelectorValue[] = [];

    if (node.prelude.type === 'SelectorList') {
      for (const sel of node.prelude.children.toArray()) {
        if (!sel.loc) {
          continue;
        }
        const rawSlice = sourceText.slice(
          sel.loc.start.offset,
          sel.loc.end.offset,
        );
        const trimmed = rawSlice.trim();
        const leadingWs = rawSlice.length - rawSlice.trimStart().length;
        const selStart = sel.loc.start.offset + leadingWs;
        const selEnd = selStart + trimmed.length;
        const range = lineIndex.offsetsToRange(selStart, selEnd);
        const entry: ParsedSelectorEntry = {
          text: trimmed,
          range,
          transformedSelector: trimmed,
        };
        selectorEntries.push(entry);
        selectorValues.push({ text: trimmed, range });
        allRawSelectors.push(trimmed);
        selectorBackrefs.push(entry);
      }
    } else {
      const rawSlice = sourceText.slice(
        node.prelude.loc.start.offset,
        node.prelude.loc.end.offset,
      );
      const trimmed = rawSlice.trim();
      const leadingWs = rawSlice.length - rawSlice.trimStart().length;
      const selStart = node.prelude.loc.start.offset + leadingWs;
      const selEnd = selStart + trimmed.length;
      const range = lineIndex.offsetsToRange(selStart, selEnd);
      const entry: ParsedSelectorEntry = {
        text: trimmed,
        range,
        transformedSelector: trimmed,
      };
      selectorEntries.push(entry);
      selectorValues.push({ text: trimmed, range });
      allRawSelectors.push(trimmed);
      selectorBackrefs.push(entry);
    }

    if (selectorEntries.length === 0) {
      continue;
    }

    const innerStart = node.block.loc.start.offset + 1;
    const innerEnd = Math.max(innerStart, node.block.loc.end.offset - 1);
    const cssText = sourceText.slice(innerStart, innerEnd);
    const styleRange = lineIndex.offsetsToRange(innerStart, innerEnd);
    const cssProperties = extractDeclarationsFromList(
      sourceText,
      node.block.children.toArray(),
      comments,
      innerStart,
      innerEnd,
      lineIndex,
    );

    const style: CSSStyle = {
      styleSheetId,
      cssProperties,
      shorthandEntries: [],
      cssText,
      range: styleRange,
    };

    const preludeText = sourceText
      .slice(node.prelude.loc.start.offset, node.prelude.loc.end.offset)
      .trim();

    const cdpRule: CSSRule = {
      styleSheetId,
      selectorList: {
        selectors: selectorValues,
        text: preludeText,
      },
      origin,
      style,
    };

    parsedRules.push({
      cdpRule,
      selectors: selectorEntries,
      blockInnerStartOffset: innerStart,
      blockInnerEndOffset: innerEnd,
    });
  }

  if (options.sourceMode === 'lynx-source' && allRawSelectors.length > 0) {
    const transformed = await transformLynxSelectorsBatch(allRawSelectors, {
      entryName: options.entryName,
      isInspectorStyleSheet: options.isInspectorStyleSheet,
    });
    for (let i = 0; i < selectorBackrefs.length; i++) {
      selectorBackrefs[i]!.transformedSelector = transformed[i]!;
    }
  }

  return parsedRules;
}

/**
 * Parses an inline `style` declaration block into a CDP `CSSStyle` with
 * 0-based `SourceRange`s.
 */
export async function parseInlineStyle(
  cssText: string,
  styleSheetId: string,
): Promise<CSSStyle> {
  if (!cssText) {
    return {
      styleSheetId,
      cssProperties: [],
      shorthandEntries: [],
      cssText: '',
      range: {
        startLine: 0,
        startColumn: 0,
        endLine: 0,
        endColumn: 0,
      },
    };
  }

  const CSS = await loadCssSerializer();
  const lineIndex = new LineIndex(cssText);
  const comments: CommentRecord[] = [];
  let children: CSSSerializer.csstree.CssNode[] = [];

  try {
    const ast = CSS.csstree.parse(cssText, {
      context: 'declarationList',
      positions: true,
      parseValue: false,
      parseCustomProperty: false,
      onComment(
        value: string,
        loc: CSSSerializer.csstree.CssLocation,
      ) {
        comments.push({
          value,
          startOffset: loc.start.offset,
          endOffset: loc.end.offset,
        });
      },
    }) as CSSSerializer.csstree.DeclarationList;
    children = ast.children.toArray();
  } catch {
    children = [];
  }

  const cssProperties = extractDeclarationsFromList(
    cssText,
    children,
    comments,
    0,
    cssText.length,
    lineIndex,
  );

  return {
    styleSheetId,
    cssProperties,
    shorthandEntries: [],
    cssText,
    range: lineIndex.offsetsToRange(0, cssText.length),
  };
}
