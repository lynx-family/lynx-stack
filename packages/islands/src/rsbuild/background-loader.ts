// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { Rspack } from '@rsbuild/core';

const HELPER_NAME = 'emitIslandEvent';
const HELPER_SOURCE =
  '\nfunction emitIslandEvent(instanceId, event) { if (typeof lynx !== \'undefined\' && typeof lynx.getJSModule === \'function\') { var emitter = lynx.getJSModule(\'GlobalEventEmitter\'); if (emitter) emitter.emit(\'@lynx-js/islands:event:\' + instanceId, [event]); } }\n';

interface Token {
  type: 'id' | 'punct' | 'string' | 'number' | 'regex' | 'template';
  value: string;
  line: number;
}

const REGEX_PREV_KEYWORDS = new Set([
  'await',
  'case',
  'delete',
  'do',
  'else',
  'in',
  'instanceof',
  'new',
  'of',
  'return',
  'throw',
  'typeof',
  'void',
  'yield',
]);

const REGEX_PREV_PUNCTS = new Set([
  '(',
  '[',
  '{',
  ',',
  ';',
  ':',
  '=',
  '?',
  '!',
  '&',
  '|',
  '^',
  '~',
  '+',
  '-',
  '*',
  '/',
  '%',
  '<',
  '>',
  '=>',
  '...',
]);

const CONTINUATION_PUNCTS = new Set([
  '=',
  '+',
  '-',
  '*',
  '/',
  '%',
  '?',
  ':',
  '&',
  '|',
  '^',
  '~',
  '!',
  '<',
  '>',
  ',',
  '.',
  '?.',
  '=>',
  '(',
  '[',
  '{',
  '...',
]);

const STATEMENT_STARTERS = new Set([
  'async',
  'break',
  'class',
  'const',
  'continue',
  'debugger',
  'do',
  'export',
  'for',
  'function',
  'if',
  'import',
  'let',
  'return',
  'switch',
  'throw',
  'try',
  'var',
  'while',
]);

function isIdentStart(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (code >= 65 && code <= 90)
    || (code >= 97 && code <= 122)
    || code === 95
    || code === 36;
}

function isIdentPart(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return isIdentStart(ch) || (code >= 48 && code <= 57);
}

function canStartRegex(prev: Token | undefined): boolean {
  if (!prev) return true;
  if (prev.type === 'punct') return REGEX_PREV_PUNCTS.has(prev.value);
  if (prev.type === 'id') return REGEX_PREV_KEYWORDS.has(prev.value);
  return false;
}

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  const templateBraceStack: number[] = [];
  let braceDepth = 0;
  let line = 1;
  let i = 0;
  const len = source.length;

  function scanTemplateChunk(): void {
    const startLine = line;
    while (i < len) {
      const ch = source[i]!;
      if (ch === '\\') {
        if (source[i + 1] === '\n') line++;
        i += 2;
        continue;
      }
      if (ch === '`') {
        i++;
        tokens.push({ type: 'template', value: '`', line: startLine });
        return;
      }
      if (ch === '$' && source[i + 1] === '{') {
        i += 2;
        braceDepth++;
        templateBraceStack.push(braceDepth);
        tokens.push({ type: 'punct', value: '${', line: startLine });
        return;
      }
      if (ch === '\n') line++;
      i++;
    }
  }

  while (i < len) {
    const ch = source[i]!;
    if (
      ch === ' ' || ch === '\t' || ch === '\r' || ch === '\f' || ch === '\v'
    ) {
      i++;
      continue;
    }
    if (ch === '\n') {
      line++;
      i++;
      continue;
    }
    if (ch === '/' && source[i + 1] === '/') {
      i += 2;
      while (i < len && source[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      i += 2;
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') line++;
        i++;
      }
      i += 2;
      continue;
    }
    if (ch === '\'' || ch === '"') {
      const quote = ch;
      const startLine = line;
      i++;
      while (i < len && source[i] !== quote) {
        if (source[i] === '\\') {
          if (source[i + 1] === '\n') line++;
          i += 2;
          continue;
        }
        if (source[i] === '\n') line++;
        i++;
      }
      i++;
      tokens.push({ type: 'string', value: quote, line: startLine });
      continue;
    }
    if (ch === '`') {
      i++;
      scanTemplateChunk();
      continue;
    }
    if (ch === '/' && canStartRegex(tokens[tokens.length - 1])) {
      const startLine = line;
      let inClass = false;
      i++;
      while (i < len) {
        const cur = source[i]!;
        if (cur === '\\') {
          i += 2;
          continue;
        }
        if (cur === '[') {
          inClass = true;
        } else if (cur === ']') {
          inClass = false;
        } else if (cur === '/' && !inClass) {
          i++;
          while (i < len && isIdentPart(source[i]!)) i++;
          break;
        } else if (cur === '\n') {
          break;
        }
        i++;
      }
      tokens.push({ type: 'regex', value: '/', line: startLine });
      continue;
    }
    if (isIdentStart(ch)) {
      const start = i;
      const startLine = line;
      i++;
      while (i < len && isIdentPart(source[i]!)) i++;
      tokens.push({
        type: 'id',
        value: source.slice(start, i),
        line: startLine,
      });
      continue;
    }
    if (ch >= '0' && ch <= '9') {
      const startLine = line;
      i++;
      while (i < len && (isIdentPart(source[i]!) || source[i] === '.')) i++;
      tokens.push({ type: 'number', value: '0', line: startLine });
      continue;
    }
    const startLine = line;
    if (ch === '.' && source[i + 1] === '.' && source[i + 2] === '.') {
      tokens.push({ type: 'punct', value: '...', line: startLine });
      i += 3;
      continue;
    }
    if (ch === '=' && source[i + 1] === '>') {
      tokens.push({ type: 'punct', value: '=>', line: startLine });
      i += 2;
      continue;
    }
    if (ch === '?' && source[i + 1] === '.') {
      tokens.push({ type: 'punct', value: '?.', line: startLine });
      i += 2;
      continue;
    }
    if (ch === '{') {
      braceDepth++;
      tokens.push({ type: 'punct', value: '{', line: startLine });
      i++;
      continue;
    }
    if (ch === '}') {
      if (templateBraceStack[templateBraceStack.length - 1] === braceDepth) {
        templateBraceStack.pop();
        braceDepth--;
        tokens.push({ type: 'punct', value: '}', line: startLine });
        i++;
        scanTemplateChunk();
        continue;
      }
      braceDepth = Math.max(0, braceDepth - 1);
      tokens.push({ type: 'punct', value: '}', line: startLine });
      i++;
      continue;
    }
    tokens.push({ type: 'punct', value: ch, line: startLine });
    i++;
  }

  return tokens;
}

function skipBalanced(
  tokens: Token[],
  start: number,
  open: string,
  close: string,
): number {
  let i = start;
  if (tokens[i]?.value !== open) return i;
  let depth = 0;
  while (i < tokens.length) {
    const value = tokens[i]!.value;
    if (value === open || (open === '{' && value === '${')) depth++;
    else if (value === close) {
      depth--;
      if (depth === 0) return i + 1;
    }
    i++;
  }
  return i;
}

function skipDefaultExpr(
  tokens: Token[],
  start: number,
  endPunct: string,
): number {
  let i = start;
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  while (i < tokens.length) {
    const tok = tokens[i]!;
    if (
      paren === 0
      && bracket === 0
      && brace === 0
      && (tok.value === ',' || tok.value === endPunct)
    ) {
      return i;
    }
    if (tok.value === '(') paren++;
    else if (tok.value === ')') paren = Math.max(0, paren - 1);
    else if (tok.value === '[') bracket++;
    else if (tok.value === ']') bracket = Math.max(0, bracket - 1);
    else if (tok.value === '{' || tok.value === '${') brace++;
    else if (tok.value === '}') brace = Math.max(0, brace - 1);
    i++;
  }
  return i;
}

function parseBindingPattern(
  tokens: Token[],
  start: number,
  bindings: Set<string>,
): number {
  const tok = tokens[start];
  if (!tok) return start;
  if (tok.type === 'id') {
    bindings.add(tok.value);
    return start + 1;
  }
  if (tok.value === '[') {
    let i = start + 1;
    while (i < tokens.length && tokens[i]!.value !== ']') {
      if (tokens[i]!.value === ',') {
        i++;
        continue;
      }
      if (tokens[i]!.value === '...') i++;
      i = parseBindingPattern(tokens, i, bindings);
      if (tokens[i]?.value === '=') {
        i = skipDefaultExpr(tokens, i + 1, ']');
      }
      if (tokens[i]?.value === ',') i++;
    }
    return tokens[i]?.value === ']' ? i + 1 : i;
  }
  if (tok.value === '{') {
    let i = start + 1;
    while (i < tokens.length && tokens[i]!.value !== '}') {
      if (tokens[i]!.value === ',') {
        i++;
        continue;
      }
      if (tokens[i]!.value === '...') {
        i = parseBindingPattern(tokens, i + 1, bindings);
      } else {
        const keyTok = tokens[i]!;
        if (keyTok.value === '[') {
          i = skipBalanced(tokens, i, '[', ']');
        } else {
          i++;
        }
        if (tokens[i]?.value === ':') {
          i = parseBindingPattern(tokens, i + 1, bindings);
        } else if (keyTok.type === 'id') {
          bindings.add(keyTok.value);
        }
        if (tokens[i]?.value === '=') {
          i = skipDefaultExpr(tokens, i + 1, '}');
        }
      }
      if (tokens[i]?.value === ',') i++;
    }
    return tokens[i]?.value === '}' ? i + 1 : i;
  }
  return start;
}

function skipInitializer(tokens: Token[], start: number): number {
  let i = start;
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  while (i < tokens.length) {
    const tok = tokens[i]!;
    if (paren === 0 && bracket === 0 && brace === 0) {
      if (tok.value === ',' || tok.value === ';' || tok.value === '}') {
        return i;
      }
      const prev = tokens[i - 1];
      if (
        prev
        && tok.line > prev.line
        && tok.type === 'id'
        && STATEMENT_STARTERS.has(tok.value)
        && !(prev.type === 'punct' && CONTINUATION_PUNCTS.has(prev.value))
      ) {
        return i;
      }
    }
    if (tok.value === '(') paren++;
    else if (tok.value === ')') paren = Math.max(0, paren - 1);
    else if (tok.value === '[') bracket++;
    else if (tok.value === ']') bracket = Math.max(0, bracket - 1);
    else if (tok.value === '{' || tok.value === '${') brace++;
    else if (tok.value === '}') brace = Math.max(0, brace - 1);
    i++;
  }
  return i;
}

function parseVariableDeclaration(
  tokens: Token[],
  start: number,
  bindings: Set<string>,
): number {
  let i = start;
  while (i < tokens.length) {
    const next = parseBindingPattern(tokens, i, bindings);
    if (next === i) break;
    i = next;
    if (tokens[i]?.value === '=') {
      i = skipInitializer(tokens, i + 1);
    }
    if (tokens[i]?.value === ',') {
      i++;
      continue;
    }
    if (tokens[i]?.value === ';') i++;
    break;
  }
  return i;
}

function parseImportDeclaration(
  tokens: Token[],
  start: number,
  bindings: Set<string>,
  ignoredRefIndices: Set<number>,
): number {
  let i = start;
  if (tokens[i]?.type === 'string') {
    return tokens[i + 1]?.value === ';' ? i + 2 : i + 1;
  }
  if (tokens[i]?.type === 'id' && tokens[i]!.value !== 'from') {
    bindings.add(tokens[i]!.value);
    ignoredRefIndices.add(i);
    i++;
    if (tokens[i]?.value === ',') i++;
  }
  if (tokens[i]?.value === '*') {
    i++;
    if (tokens[i]?.value === 'as' && tokens[i + 1]?.type === 'id') {
      bindings.add(tokens[i + 1]!.value);
      ignoredRefIndices.add(i + 1);
      i += 2;
    }
  } else if (tokens[i]?.value === '{') {
    i++;
    while (i < tokens.length && tokens[i]!.value !== '}') {
      if (tokens[i]!.value === ',') {
        i++;
        continue;
      }
      const importedIndex = i;
      const imported = tokens[i]!;
      ignoredRefIndices.add(importedIndex);
      i++;
      if (tokens[i]?.value === 'as' && tokens[i + 1]?.type === 'id') {
        bindings.add(tokens[i + 1]!.value);
        ignoredRefIndices.add(i + 1);
        i += 2;
      } else if (imported.type === 'id') {
        bindings.add(imported.value);
      }
      if (tokens[i]?.value === ',') i++;
    }
    if (tokens[i]?.value === '}') i++;
  }
  if (tokens[i]?.value === 'from') i++;
  if (tokens[i]?.type === 'string') i++;
  if (tokens[i]?.value === 'with' || tokens[i]?.value === 'assert') {
    i = skipBalanced(tokens, i + 1, '{', '}');
  }
  if (tokens[i]?.value === ';') i++;
  return i;
}

/**
 * Determine whether a background script contains an unbound reference to
 * `emitIslandEvent` and has no top-level binding declaring it.
 */
export function shouldInjectEmitIslandEvent(source: string): boolean {
  if (!source.includes(HELPER_NAME)) return false;

  const tokens = tokenize(source);
  const topLevelBindings = new Set<string>();
  const ignoredRefIndices = new Set<number>();

  let i = 0;
  let blockDepth = 0;
  while (i < tokens.length) {
    const tok = tokens[i]!;
    if (tok.value === '{') {
      blockDepth++;
      i++;
      continue;
    }
    if (tok.value === '}') {
      blockDepth = Math.max(0, blockDepth - 1);
      i++;
      continue;
    }
    if (blockDepth === 0 && tok.type === 'id' && tok.value === 'import') {
      // Dynamic `import(...)` and `import.meta` are expressions, not declarations.
      const next = tokens[i + 1]?.value;
      if (next !== '(' && next !== '.') {
        i = parseImportDeclaration(
          tokens,
          i + 1,
          topLevelBindings,
          ignoredRefIndices,
        );
        continue;
      }
    }
    if (blockDepth === 0 && tok.type === 'id' && tok.value === 'export') {
      i++;
      if (tokens[i]?.value === 'default') i++;
      if (tokens[i]?.value === '{') {
        i = skipBalanced(tokens, i, '{', '}');
      }
      continue;
    }
    if (
      tok.type === 'id'
      && (tok.value === 'function'
        || (tok.value === 'async' && tokens[i + 1]?.value === 'function'))
    ) {
      const fnIndex = tok.value === 'async' ? i + 1 : i;
      let cursor = fnIndex + 1;
      if (tokens[cursor]?.value === '*') cursor++;
      const prev = tokens[i - 1]?.value;
      const isDeclaration = blockDepth === 0
        && (!prev || prev === ';' || prev === '}' || prev === 'export'
          || prev === 'default');
      if (isDeclaration && tokens[cursor]?.type === 'id') {
        topLevelBindings.add(tokens[cursor]!.value);
        cursor++;
      } else if (tokens[cursor]?.type === 'id') {
        cursor++;
      }
      cursor = skipBalanced(tokens, cursor, '(', ')');
      cursor = skipBalanced(tokens, cursor, '{', '}');
      i = cursor;
      continue;
    }
    if (tok.type === 'id' && tok.value === 'class') {
      let cursor = i + 1;
      if (blockDepth === 0 && tokens[cursor]?.type === 'id') {
        topLevelBindings.add(tokens[cursor]!.value);
        cursor++;
      }
      while (cursor < tokens.length && tokens[cursor]!.value !== '{') cursor++;
      i = skipBalanced(tokens, cursor, '{', '}');
      continue;
    }
    if (
      tok.type === 'id'
      && (tok.value === 'var'
        || (blockDepth === 0 && (tok.value === 'let' || tok.value === 'const')))
    ) {
      i = parseVariableDeclaration(tokens, i + 1, topLevelBindings);
      continue;
    }
    // Skip arrow function bodies so nested `var` declarations don't leak to top level.
    if (tok.value === '=>' && tokens[i + 1]?.value === '{') {
      i = skipBalanced(tokens, i + 1, '{', '}');
      continue;
    }
    i++;
  }

  if (topLevelBindings.has(HELPER_NAME)) return false;

  for (let idx = 0; idx < tokens.length; idx++) {
    const tok = tokens[idx]!;
    if (tok.type !== 'id' || tok.value !== HELPER_NAME) continue;
    if (ignoredRefIndices.has(idx)) continue;
    const prev = tokens[idx - 1]?.value;
    if (prev === '.' || prev === '?.') continue;
    return true;
  }

  return false;
}

const backgroundLoader: Rspack.LoaderDefinitionFunction = function(
  source,
  sourceMap,
  meta,
) {
  // A hoisted binding preserves the script's directives and source positions.
  if (shouldInjectEmitIslandEvent(source)) {
    source += HELPER_SOURCE;
  }
  this.callback(null, source, sourceMap, meta);
};

export default backgroundLoader;
