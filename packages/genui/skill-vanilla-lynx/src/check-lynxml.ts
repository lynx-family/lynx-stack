#!/usr/bin/env node
// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parse } from 'acorn';
import type { Comment as AcornComment, Node as AcornNode } from 'acorn';

import {
  parseLynxXMLResources,
  validateLynxXMLPage,
} from '@lynx-js/lynx-xml/parser';
import type { LynxXMLElementNode } from '@lynx-js/lynx-xml/parser';

import {
  DISALLOWED_PAGE_TAG_HINTS,
  SVG_LEAF_HINT,
  checkPageTree,
} from './page-check.js';
import { checkStyleBlock } from './style-check.js';
import {
  BACKGROUND_WRAPPER_PARAMS,
  BACKGROUND_WRAPPER_PARAM_SET,
  runTypeDrivenChecks,
} from './type-check.js';
import type {
  CheckIssue,
  IssueCode,
  ScriptThread,
  TypeCheckSection,
} from './type-check.js';

export type { CheckIssue, IssueCode, ScriptThread };

export interface CheckResult {
  ok: boolean;
  issues: CheckIssue[];
  warnings?: string[];
}

interface InlineScriptBlock {
  content: string;
  contentStart: number;
  hasLynxRuntime: boolean;
}

interface InlineStyleBlock {
  content: string;
  contentStart: number;
}

interface ParsedEnvelope {
  page?: LynxXMLElementNode | undefined;
  inlineStyles: InlineStyleBlock[];
  mainScripts: InlineScriptBlock[];
  backgroundScripts: InlineScriptBlock[];
  mainHasRuntime: boolean;
  backgroundHasRuntime: boolean;
}

interface AstNode extends AcornNode {
  body?: AstNode | AstNode[];
  expression?: AstNode;
}

// Native LynxML (`lynxml_parser.cc`) treats `</script ...>` / `</style ...>`
// with optional ASCII whitespace before `>` as a closing tag for raw blocks.
const WHITESPACE_CLOSING_SCRIPT = /<\/script[\t\n\f\r ]+>/u;
const WHITESPACE_CLOSING_STYLE = /<\/style[\t\n\f\r ]+>/u;

// Disallow TypeScript suppression directives in `.lynxml` scripts so generated
// code cannot silently silence type-driven validation. Matches TypeScript's
// lexer rules across single-line (`//`, `///`), JSDoc, multiline block
// comments, Unicode whitespace (such as U+00A0), and trailing characters.
const TS_SUPPRESSION_DIRECTIVE = /^@ts-(?:nocheck|ignore|expect-error)/iu;

function findSuppressionDirective(comment: AcornComment): string | null {
  if (comment.type === 'Line') {
    const trimmed = comment.value.replace(/^\/?/u, '').trimStart();
    const match = TS_SUPPRESSION_DIRECTIVE.exec(trimmed);
    return match?.[0] ?? null;
  }
  for (const line of comment.value.split(/\r\n?|[\n\u2028\u2029]/u)) {
    const stripped = line.trimStart().replace(/^[/*]+/u, '').trimStart();
    const match = TS_SUPPRESSION_DIRECTIVE.exec(stripped);
    if (match !== null) {
      return match[0];
    }
  }
  return null;
}

const BACKGROUND_WRAPPER_PREFIX = `(function(${
  BACKGROUND_WRAPPER_PARAMS.join(', ')
}){\n`;
const BACKGROUND_WRAPPER_SUFFIX = '\n});';

const LYNX_RUNTIME_PATH_PATTERN =
  /\/@lynx-js\/lynx-runtime(?:@[^/]+)?\/dist\/iife\/(mts|bts)\.js$/u;

const SCRIPT_MERGE_SEPARATOR = '\n;\n';

function isASCIIWhitespace(ch: string): boolean {
  return (
    ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f'
  );
}

function trimASCIIWhitespace(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && isASCIIWhitespace(value[start]!)) {
    start += 1;
  }
  while (end > start && isASCIIWhitespace(value[end - 1]!)) {
    end -= 1;
  }
  return value.slice(start, end);
}

function matchLynxRuntimeSrc(src: string): 'mts' | 'bts' | null {
  let pathname: string;
  try {
    pathname = new URL(src, 'https://example.invalid').pathname;
  } catch {
    return null;
  }
  const match = LYNX_RUNTIME_PATH_PATTERN.exec(pathname);
  return match?.[1] === 'mts' || match?.[1] === 'bts' ? match[1] : null;
}

function buildLineStarts(source: string): number[] {
  const starts = [0];
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '\n' || ch === '\u2028' || ch === '\u2029') {
      starts.push(i + 1);
    } else if (ch === '\r') {
      if (source[i + 1] === '\n') {
        i += 1;
      }
      starts.push(i + 1);
    }
  }
  return starts;
}

function offsetToLineColumn(
  lineStarts: number[],
  sourceLength: number,
  rawOffset: number,
): { line: number; column: number } {
  const offset = Math.max(0, Math.min(rawOffset, sourceLength));
  let low = 0;
  let high = lineStarts.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if ((lineStarts[mid] ?? 0) <= offset) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  const lineStart = lineStarts[low] ?? 0;
  return {
    line: low + 1,
    column: offset - lineStart + 1,
  };
}

function getEnvelopeErrorHint(
  source: string,
  offset: number,
  message: string,
): string | undefined {
  if (
    source.startsWith('<?xml', offset)
    || source.startsWith('<?XML', offset)
  ) {
    return 'XML declarations (`<?xml ...?>`) are not allowed in `.lynxml`; start with `<!doctype lynx>` or `<lynx engine-version="...">`.';
  }
  if (message.includes('CDATA')) {
    return 'Remove `<![CDATA[...]]>` wrappers; `.lynxml` does not support CDATA sections.';
  }
  if (message === 'unexpected content outside a section') {
    const before = trimASCIIWhitespace(source.slice(0, offset));
    let closedTag: 'script' | 'style' | undefined;
    if (before.endsWith('</script>')) {
      closedTag = 'script';
    } else if (before.endsWith('</style>')) {
      closedTag = 'style';
    }
    if (closedTag !== undefined) {
      const rest = source.slice(offset);
      const nextSameClose = rest.indexOf(`</${closedTag}>`);
      if (nextSameClose !== -1) {
        const nextBoundary = rest.search(/<(?:script|style|page)\b|<\/lynx>/u);
        if (nextBoundary === -1 || nextSameClose < nextBoundary) {
          return `A \`<${closedTag}>\` block cannot contain a literal \`</${closedTag}>\` closing tag (including optional ASCII whitespace before \`>\`), even inside strings or comments.`;
        }
      }
    }
  }
  if (message.includes('\'config\'')) {
    return 'Pass a quoted JSON object string, for example `config=\'{}\'`.';
  }
  return undefined;
}

function parseEnvelope(
  source: string,
  lineStarts: number[],
  issues: CheckIssue[],
): ParsedEnvelope | null {
  const addEnvelopeError = (
    offset: number,
    message: string,
    hint?: string,
  ): null => {
    const { line, column } = offsetToLineColumn(
      lineStarts,
      source.length,
      offset,
    );
    const issue: CheckIssue = {
      line,
      column,
      code: 'envelope-error',
      message,
    };
    if (hint !== undefined) {
      issue.hint = hint;
    }
    issues.push(issue);
    return null;
  };

  const parsed = parseLynxXMLResources(source);
  if (!parsed.success) {
    return addEnvelopeError(
      parsed.error.offset,
      parsed.error.message,
      getEnvelopeErrorHint(source, parsed.error.offset, parsed.error.message),
    );
  }

  if (trimASCIIWhitespace(parsed.engineVersion).length === 0) {
    return addEnvelopeError(
      parsed.rootOpenTagOffset,
      '\'<lynx>\' requires a non-empty \'engine-version\' attribute.',
    );
  }

  if (parsed.page !== undefined) {
    const pageCheck = validateLynxXMLPage(parsed.page);
    if (!pageCheck.success) {
      const textInsideMatch =
        /text content inside '<([^>]+)>' must be wrapped in '<text>'$/u.exec(
          pageCheck.message,
        );
      const containerTag = textInsideMatch?.[1]?.toLowerCase();
      if (containerTag === 'svg') {
        const { line, column } = offsetToLineColumn(
          lineStarts,
          source.length,
          pageCheck.offset,
        );
        issues.push({
          line,
          column,
          code: 'page-error',
          message: 'Lynx `<svg>` cannot contain inner text content.',
          hint: SVG_LEAF_HINT,
        });
        return null;
      }
      const tagHint = containerTag === undefined
        ? undefined
        : DISALLOWED_PAGE_TAG_HINTS.get(containerTag);
      return addEnvelopeError(pageCheck.offset, pageCheck.message, tagHint);
    }
  }

  const threads: Record<
    ScriptThread,
    {
      blocks: InlineScriptBlock[];
      expectedRuntime: 'mts' | 'bts';
      hasRuntimeTag: boolean;
      hasRuntime: boolean;
    }
  > = {
    main: {
      blocks: [],
      expectedRuntime: 'mts',
      hasRuntimeTag: false,
      hasRuntime: false,
    },
    background: {
      blocks: [],
      expectedRuntime: 'bts',
      hasRuntimeTag: false,
      hasRuntime: false,
    },
  };
  const inlineStyles: InlineStyleBlock[] = [];
  let hasExternalMainScript = false;
  let firstWhitespaceClose:
    | { offset: number; tag: 'style' | 'script' }
    | undefined;

  for (let index = 0; index < parsed.resources.length; index += 1) {
    const resource = parsed.resources[index]!;
    const location = parsed.resourceLocations[index]!;

    if (resource.kind === 'style') {
      if (resource.src === undefined) {
        if (firstWhitespaceClose === undefined) {
          const match = WHITESPACE_CLOSING_STYLE.exec(resource.content);
          if (match !== null) {
            firstWhitespaceClose = {
              offset: location.contentStart + match.index,
              tag: 'style',
            };
          }
        }
        inlineStyles.push({
          content: resource.content,
          contentStart: location.contentStart,
        });
      }
      continue;
    }

    const state = threads[resource.kind];
    if (resource.src !== undefined) {
      if (resource.kind === 'main') {
        hasExternalMainScript = true;
      }
      if (matchLynxRuntimeSrc(resource.src) === state.expectedRuntime) {
        if (state.hasRuntimeTag) {
          return addEnvelopeError(
            location.offset,
            `Duplicate \`@lynx-js/lynx-runtime\` \`<script src>\` on \`<script thread="${resource.kind}">\`.`,
            'Load `@lynx-js/lynx-runtime` once per thread.',
          );
        }
        state.hasRuntimeTag = true;
        if (!resource.async) {
          state.hasRuntime = true;
        }
      }
      continue;
    }

    if (firstWhitespaceClose === undefined) {
      const match = WHITESPACE_CLOSING_SCRIPT.exec(resource.content);
      if (match !== null) {
        firstWhitespaceClose = {
          offset: location.contentStart + match.index,
          tag: 'script',
        };
      }
    }
    state.blocks.push({
      content: resource.content,
      contentStart: location.contentStart,
      hasLynxRuntime: state.hasRuntime,
    });
  }

  if (firstWhitespaceClose !== undefined) {
    const { offset, tag } = firstWhitespaceClose;
    return addEnvelopeError(
      offset,
      `Literal closing sequence \`</${tag} ...>\` inside \`<${tag}>\` is not allowed.`,
      `A \`<${tag}>\` block cannot contain a literal \`</${tag}>\` closing tag (including optional ASCII whitespace before \`>\`), even inside strings or comments.`,
    );
  }

  if (
    parsed.page === undefined
    && !hasExternalMainScript
    && threads.main.blocks.every((script) =>
      trimASCIIWhitespace(script.content).length === 0
    )
  ) {
    return addEnvelopeError(
      threads.main.blocks[0]!.contentStart,
      '`<script thread="main">` must not be empty when `<page>` is omitted.',
      'Declare an initial tree in `<page>` or provide non-empty main-thread script logic.',
    );
  }

  return {
    page: parsed.page,
    inlineStyles,
    mainScripts: threads.main.blocks,
    backgroundScripts: threads.background.blocks,
    mainHasRuntime: threads.main.hasRuntime,
    backgroundHasRuntime: threads.background.hasRuntime,
  };
}

function isAstNode(value: unknown): value is AstNode {
  return (
    typeof value === 'object'
    && value !== null
    && typeof (value as { type?: unknown }).type === 'string'
    && typeof (value as { start?: unknown }).start === 'number'
    && typeof (value as { end?: unknown }).end === 'number'
  );
}

function forEachChildAstNode(
  node: AstNode,
  callback: (child: AstNode) => void,
): void {
  for (const [key, value] of Object.entries(node)) {
    if (key === 'range' || key === 'loc') {
      continue;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        if (isAstNode(item)) {
          callback(item);
        }
      }
    } else if (isAstNode(value)) {
      callback(value);
    }
  }
}

function unwrapExpression(node: AstNode | null | undefined): AstNode | null {
  let current = node ?? null;
  while (
    current !== null
    && (current.type === 'ParenthesizedExpression'
      || current.type === 'ChainExpression')
  ) {
    current = current.expression ?? null;
  }
  return current;
}

function hasEsmImportOrExport(programNode: AstNode): boolean {
  const body = Array.isArray(programNode.body) ? programNode.body : [];
  return body.some(
    (stmt) =>
      stmt.type === 'ImportDeclaration'
      || stmt.type === 'ExportNamedDeclaration'
      || stmt.type === 'ExportDefaultDeclaration'
      || stmt.type === 'ExportAllDeclaration',
  );
}

function reportSyntaxFailure(
  error: unknown,
  section: TypeCheckSection,
  localOffsetAdjust: number,
  thread: ScriptThread,
  toLineColumn: (docOffset: number) => { line: number; column: number },
  issues: CheckIssue[],
): void {
  const syntaxError = error as { pos?: number; message?: string };
  const rawPos = typeof syntaxError.pos === 'number' ? syntaxError.pos : 0;
  const clampedLocal = Math.max(
    0,
    Math.min(rawPos + localOffsetAdjust, section.content.length),
  );
  const { line, column } = toLineColumn(section.toDocumentOffset(clampedLocal));
  const rawMessage = (syntaxError.message ?? 'JavaScript syntax error').replace(
    /\s*\(\d+:\d+\)$/,
    '',
  );

  const redeclaredMatch = /^Identifier '([^']+)' has already been declared$/
    .exec(rawMessage);

  if (redeclaredMatch === null) {
    try {
      const moduleAst = parse(section.content, {
        ecmaVersion: 'latest',
        sourceType: 'module',
      }) as AstNode;
      if (hasEsmImportOrExport(moduleAst)) {
        issues.push({
          line,
          column,
          code: 'unsupported-syntax',
          thread,
          message:
            `ESM \`import\`/\`export\` syntax is not supported in raw \`.lynxml\` \`<script thread="${thread}">\`: ${rawMessage}.`,
          hint:
            'Write classic script statements in `.lynxml`, or build external background modules separately and load them with `lynx.fetchBundle()` + `lynx.loadScript()`.',
        });
        return;
      }
    } catch {
      // Fall through to report standard syntax error.
    }
  }

  const collidedParam = redeclaredMatch?.[1];
  const issue: CheckIssue = {
    line,
    column,
    code: 'syntax-error',
    thread,
    message:
      `JavaScript syntax error in \`<script thread="${thread}">\`: ${rawMessage}.`,
  };
  if (
    thread === 'background'
    && collidedParam !== undefined
    && BACKGROUND_WRAPPER_PARAM_SET.has(collidedParam)
  ) {
    issue.symbol = collidedParam;
    issue.hint =
      `\`<script thread="background">\` executes inside Lynx's \`app-service.js\` factory function where \`${collidedParam}\` is already a formal parameter; rename this top-level lexical binding or scope it inside a block/function.`;
  }
  issues.push(issue);
}

function getWrappedBackgroundBlock(program: AstNode): AstNode | null {
  const topBody = Array.isArray(program.body) ? program.body : [];
  const candidateFn = topBody.length === 1
    ? unwrapExpression(topBody[0]?.expression)
    : null;
  return candidateFn?.type === 'FunctionExpression'
      && isAstNode(candidateFn.body)
    ? candidateFn.body
    : null;
}

function isValidWrappedBackgroundBlock(
  candidateBlock: AstNode | null,
  contentLength: number,
): boolean {
  const expectedBlockStart = BACKGROUND_WRAPPER_PREFIX.length - 2;
  const expectedBlockEnd = BACKGROUND_WRAPPER_PREFIX.length + contentLength + 2;
  return (
    candidateBlock !== null
    && candidateBlock.start === expectedBlockStart
    && candidateBlock.end === expectedBlockEnd
  );
}

function parseAndValidateSyntax(
  section: TypeCheckSection,
  thread: ScriptThread,
  toLineColumn: (docOffset: number) => { line: number; column: number },
  issues: CheckIssue[],
): boolean {
  const comments: AcornComment[] = [];
  let program: AstNode;
  let offsetAdjust = 0;
  let userStart = 0;
  let userEnd = section.content.length;

  if (thread === 'background') {
    const wrappedSource =
      `${BACKGROUND_WRAPPER_PREFIX}${section.content}${BACKGROUND_WRAPPER_SUFFIX}`;
    try {
      program = parse(wrappedSource, {
        ecmaVersion: 'latest',
        sourceType: 'script',
        onComment: comments,
      }) as AstNode;
    } catch (error) {
      reportSyntaxFailure(
        error,
        section,
        -BACKGROUND_WRAPPER_PREFIX.length,
        thread,
        toLineColumn,
        issues,
      );
      return false;
    }

    const candidateBlock = getWrappedBackgroundBlock(program);
    if (
      !isValidWrappedBackgroundBlock(candidateBlock, section.content.length)
    ) {
      try {
        parse(section.content, {
          ecmaVersion: 'latest',
          sourceType: 'script',
          allowReturnOutsideFunction: true,
        });
      } catch (standaloneError) {
        reportSyntaxFailure(
          standaloneError,
          section,
          0,
          thread,
          toLineColumn,
          issues,
        );
        return false;
      }
      const prematureEnd = candidateBlock === null
        ? 0
        : candidateBlock.end - 1 - BACKGROUND_WRAPPER_PREFIX.length;
      const { line, column } = toLineColumn(
        section.toDocumentOffset(
          Math.max(0, Math.min(prematureEnd, section.content.length)),
        ),
      );
      issues.push({
        line,
        column,
        code: 'syntax-error',
        thread,
        message:
          'JavaScript syntax error in `<script thread="background">`: unbalanced closing brace `}`.',
      });
      return false;
    }

    offsetAdjust = -BACKGROUND_WRAPPER_PREFIX.length;
    userStart = BACKGROUND_WRAPPER_PREFIX.length;
    userEnd = BACKGROUND_WRAPPER_PREFIX.length + section.content.length;
  } else {
    try {
      program = parse(section.content, {
        ecmaVersion: 'latest',
        sourceType: 'script',
        onComment: comments,
      }) as AstNode;
    } catch (error) {
      reportSyntaxFailure(
        error,
        section,
        0,
        thread,
        toLineColumn,
        issues,
      );
      return false;
    }
  }

  const reportAtOffset = (
    rawStart: number,
    code: IssueCode,
    message: string,
    hint?: string,
  ): void => {
    const localOffset = Math.max(
      0,
      Math.min(rawStart + offsetAdjust, section.content.length),
    );
    const { line, column } = toLineColumn(
      section.toDocumentOffset(localOffset),
    );
    const issue: CheckIssue = {
      line,
      column,
      code,
      thread,
      message,
    };
    if (hint !== undefined) {
      issue.hint = hint;
    }
    issues.push(issue);
  };

  for (const comment of comments) {
    if (comment.start < userStart || comment.end > userEnd) {
      continue;
    }
    const directive = findSuppressionDirective(comment);
    if (directive !== null) {
      reportAtOffset(
        comment.start,
        'unsupported-syntax',
        `TypeScript suppression directive \`${directive}\` is not allowed in \`.lynxml\` \`<script thread="${thread}">\`.`,
        'Remove `@ts-nocheck`, `@ts-ignore`, and `@ts-expect-error` comments and fix the underlying API or thread issue instead.',
      );
    }
  }

  const walkUnsupported = (node: AstNode): void => {
    if (node.start >= userStart && node.end <= userEnd) {
      if (node.type === 'WithStatement') {
        reportAtOffset(
          node.start,
          'unsupported-syntax',
          `\`with\` statements are not supported in \`<script thread="${thread}">\`.`,
        );
      } else if (node.type === 'ImportExpression') {
        reportAtOffset(
          node.start,
          'unsupported-syntax',
          `Dynamic \`import()\` is not supported in raw \`.lynxml\` \`<script thread="${thread}">\`.`,
          'Load external background bundles with `lynx.fetchBundle()` and `lynx.loadScript()`.',
        );
      }
    }
    forEachChildAstNode(node, walkUnsupported);
  };
  walkUnsupported(program);

  return true;
}

function validateSingleBlockSyntax(
  block: InlineScriptBlock,
  thread: ScriptThread,
  toLineColumn: (docOffset: number) => { line: number; column: number },
  issues: CheckIssue[],
): boolean {
  const section: TypeCheckSection = {
    content: block.content,
    toDocumentOffset: (local) => block.contentStart + local,
    hasThreadRuntime: false,
  };
  if (thread === 'background') {
    const wrapped =
      `${BACKGROUND_WRAPPER_PREFIX}${block.content}${BACKGROUND_WRAPPER_SUFFIX}`;
    try {
      const parsed = parse(wrapped, {
        ecmaVersion: 'latest',
        sourceType: 'script',
      }) as AstNode;
      if (
        isValidWrappedBackgroundBlock(
          getWrappedBackgroundBlock(parsed),
          block.content.length,
        )
      ) {
        return true;
      }
      parseAndValidateSyntax(section, thread, toLineColumn, issues);
      return false;
    } catch (error) {
      reportSyntaxFailure(
        error,
        section,
        -BACKGROUND_WRAPPER_PREFIX.length,
        thread,
        toLineColumn,
        issues,
      );
      return false;
    }
  }
  try {
    parse(block.content, { ecmaVersion: 'latest', sourceType: 'script' });
    return true;
  } catch (error) {
    reportSyntaxFailure(error, section, 0, thread, toLineColumn, issues);
    return false;
  }
}

function analyzeThreadScripts(
  blocks: InlineScriptBlock[],
  hasThreadRuntime: boolean,
  thread: ScriptThread,
  toLineColumn: (docOffset: number) => { line: number; column: number },
  issues: CheckIssue[],
  warnings: Set<string>,
): void {
  if (blocks.length === 0) {
    return;
  }

  let section: TypeCheckSection;
  if (blocks.length === 1) {
    const block = blocks[0]!;
    section = {
      content: block.content,
      toDocumentOffset: (local) => block.contentStart + local,
      runtimeAvailableFrom: block.hasLynxRuntime ? 0 : undefined,
      hasThreadRuntime,
    };
  } else {
    let syntaxOk = true;
    for (const block of blocks) {
      if (!validateSingleBlockSyntax(block, thread, toLineColumn, issues)) {
        syntaxOk = false;
      }
    }
    if (!syntaxOk) {
      return;
    }

    const segments: Array<{
      mergedStart: number;
      mergedEnd: number;
      contentStart: number;
    }> = [];
    let merged = '';
    let runtimeAvailableFrom: number | undefined;

    for (let i = 0; i < blocks.length; i += 1) {
      const block = blocks[i]!;
      if (i > 0) {
        merged += SCRIPT_MERGE_SEPARATOR;
      }
      const mergedStart = merged.length;
      merged += block.content;
      const mergedEnd = merged.length;
      segments.push({
        mergedStart,
        mergedEnd,
        contentStart: block.contentStart,
      });
      if (block.hasLynxRuntime && runtimeAvailableFrom === undefined) {
        runtimeAvailableFrom = mergedStart;
      }
    }

    section = {
      content: merged,
      toDocumentOffset: (localOffset: number): number => {
        for (const seg of segments) {
          if (localOffset <= seg.mergedEnd) {
            const within = Math.max(0, localOffset - seg.mergedStart);
            return seg.contentStart + within;
          }
        }
        const last = segments[segments.length - 1]!;
        return last.contentStart + (last.mergedEnd - last.mergedStart);
      },
      runtimeAvailableFrom,
      hasThreadRuntime,
    };
  }

  if (!parseAndValidateSyntax(section, thread, toLineColumn, issues)) {
    return;
  }

  const outcome = runTypeDrivenChecks(section, thread, toLineColumn, issues);
  if (!outcome.ran && outcome.warning !== undefined) {
    warnings.add(outcome.warning);
  }
}

export function checkLynxmlSource(source: string): CheckResult {
  const issues: CheckIssue[] = [];
  const warnings = new Set<string>();
  const lineStarts = buildLineStarts(source);
  const toLineColumn = (docOffset: number): { line: number; column: number } =>
    offsetToLineColumn(lineStarts, source.length, docOffset);

  const envelope = parseEnvelope(source, lineStarts, issues);

  if (envelope !== null) {
    for (const styleBlock of envelope.inlineStyles) {
      checkStyleBlock(
        styleBlock.content,
        styleBlock.contentStart,
        toLineColumn,
        issues,
      );
    }
    if (envelope.page !== undefined) {
      checkPageTree(envelope.page, toLineColumn, issues);
    }
    analyzeThreadScripts(
      envelope.mainScripts,
      envelope.mainHasRuntime,
      'main',
      toLineColumn,
      issues,
      warnings,
    );
    analyzeThreadScripts(
      envelope.backgroundScripts,
      envelope.backgroundHasRuntime,
      'background',
      toLineColumn,
      issues,
      warnings,
    );
  }

  issues.sort((a, b) => a.line - b.line || a.column - b.column);
  const result: CheckResult = {
    ok: issues.length === 0,
    issues,
  };
  if (warnings.size > 0) {
    result.warnings = [...warnings];
  }
  return result;
}

function formatUsage(): string {
  return [
    'Usage: node check-lynxml.mjs [--json] <file.lynxml|-> [...]',
    '',
    'Statically validates build-free Lynx XML (.lynxml) artifacts:',
    '  - Document envelope and optional `<page>` markup (`<lynx engine-version="..." [config=\'...\']>`, `<page>`, `<style>`, `<script>`)',
    '  - Inline `<style>` and `style="..."` CSS syntax, at-rules, and Lynx CSS property support (`@lynx-js/css-defines`)',
    '  - `<page>` HTML/deprecated tags, CSS-only XML attributes, and Lynx `<svg>` leaf usage',
    '  - JavaScript classic-script syntax and BTS wrapper boundaries in `<script thread="main">` and `<script thread="background">`',
    '  - Type-driven Lynx API, Element PAPI, LynxRuntime, and thread-global validation (when `typescript` is available)',
  ].join('\n');
}

function runCli(argv: string[]): void {
  let jsonOutput = false;
  const targets: string[] = [];

  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') {
      console.info(formatUsage());
      return;
    }
    if (arg === '--json') {
      jsonOutput = true;
      continue;
    }
    if (arg.startsWith('-') && arg !== '-') {
      console.error(`Unknown option: ${arg}\n\n${formatUsage()}`);
      process.exitCode = 1;
      return;
    }
    targets.push(arg);
  }

  if (targets.length === 0) {
    console.error(formatUsage());
    process.exitCode = 1;
    return;
  }

  const fileReports: Array<{
    file: string;
    ok: boolean;
    issues: CheckIssue[];
    warnings?: string[];
  }> = [];
  const allWarnings = new Set<string>();
  let allOk = true;

  for (const target of targets) {
    const displayFile = target === '-' ? '<stdin>' : target;
    let source: string;
    try {
      source = target === '-'
        ? readFileSync(0, 'utf8')
        : readFileSync(resolve(target), 'utf8');
    } catch (error) {
      allOk = false;
      const message = error instanceof Error ? error.message : String(error);
      fileReports.push({
        file: displayFile,
        ok: false,
        issues: [
          {
            line: 1,
            column: 1,
            code: 'envelope-error',
            message: `Failed to read file: ${message}`,
          },
        ],
      });
      continue;
    }

    const result = checkLynxmlSource(source);
    if (!result.ok) {
      allOk = false;
    }
    const report: {
      file: string;
      ok: boolean;
      issues: CheckIssue[];
      warnings?: string[];
    } = {
      file: displayFile,
      ok: result.ok,
      issues: result.issues,
    };
    if (result.warnings !== undefined && result.warnings.length > 0) {
      report.warnings = result.warnings;
      for (const warning of result.warnings) {
        allWarnings.add(warning);
      }
    }
    fileReports.push(report);
  }

  if (jsonOutput) {
    const payload: {
      ok: boolean;
      files: typeof fileReports;
      warnings?: string[];
    } = {
      ok: allOk,
      files: fileReports,
    };
    if (allWarnings.size > 0) {
      payload.warnings = [...allWarnings];
    }
    console.info(JSON.stringify(payload, null, 2));
  } else {
    for (const warning of allWarnings) {
      console.error(`WARN ${warning}`);
    }
    for (const report of fileReports) {
      if (report.ok) {
        console.info(`OK ${report.file}`);
        continue;
      }
      const shownHints = new Set<string>();
      for (const issue of report.issues) {
        const scopeLabel = issue.thread === undefined
          ? issue.code
          : `${issue.code}/${issue.thread}`;
        console.error(
          `${report.file}:${issue.line}:${issue.column} error [${scopeLabel}] ${issue.message}`,
        );
        if (issue.hint !== undefined && !shownHints.has(issue.hint)) {
          shownHints.add(issue.hint);
          console.error(`  Hint: ${issue.hint}`);
        }
      }
    }
  }

  if (!allOk) {
    process.exitCode = 1;
  }
}

function isDirectExecution(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) {
    return false;
  }
  try {
    return (
      realpathSync(resolve(entry))
        === realpathSync(fileURLToPath(import.meta.url))
    );
  } catch {
    return resolve(entry) === resolve(fileURLToPath(import.meta.url));
  }
}

if (isDirectExecution()) {
  runCli(process.argv.slice(2));
}
