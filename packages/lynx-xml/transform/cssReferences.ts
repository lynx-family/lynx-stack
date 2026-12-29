// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

const SCHEME_PATTERN = /^([a-zA-Z][a-zA-Z\d+.-]*):/u;
const SPECIAL_SCHEMES = new Set(['http', 'https', 'ws', 'wss', 'ftp', 'file']);

export type UnresolvedExternalCSSReference =
  | { kind: 'import' }
  | { kind: 'relative-url'; ref: string };

function isHexDigit(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39)
    || (code >= 0x41 && code <= 0x46)
    || (code >= 0x61 && code <= 0x66)
  );
}

function isNewline(code: number): boolean {
  return code === 0x0a || code === 0x0c || code === 0x0d;
}

function isWhitespace(code: number): boolean {
  return code === 0x20 || code === 0x09 || isNewline(code);
}

function trimCssWhitespace(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && isWhitespace(value.charCodeAt(start))) start++;
  while (end > start && isWhitespace(value.charCodeAt(end - 1))) end--;
  return value.slice(start, end);
}

function isAbsoluteCssUrl(rawValue: string): boolean {
  const value = trimCssWhitespace(rawValue);
  if (value.length === 0) return true;
  if (value.startsWith('#')) return true;
  const match = SCHEME_PATTERN.exec(value);
  if (!match) return false;
  const scheme = match[1]!.toLowerCase();
  if (SPECIAL_SCHEMES.has(scheme)) {
    return value.slice(match[0].length).startsWith('//');
  }
  return true;
}

function sanitizeDiagnosticCssRef(rawValue: string): string {
  const value = trimCssWhitespace(rawValue);
  if (value.startsWith('//')) {
    try {
      const parsed = new URL(`https:${value}`);
      parsed.username = '';
      parsed.password = '';
      const hasSearch = parsed.search.length > 0;
      const hasHash = parsed.hash.length > 0;
      parsed.search = '';
      parsed.hash = '';
      return `${parsed.href.slice('https:'.length)}${hasSearch ? '?...' : ''}${
        hasHash ? '#...' : ''
      }`;
    } catch {
      return '//...';
    }
  }
  const queryIdx = value.indexOf('?');
  const hashIdx = value.indexOf('#');
  let cut = -1;
  if (queryIdx !== -1 && hashIdx !== -1) {
    cut = Math.min(queryIdx, hashIdx);
  } else if (queryIdx !== -1) {
    cut = queryIdx;
  } else if (hashIdx !== -1) {
    cut = hashIdx;
  }
  if (cut === -1) return value;
  const base = value.slice(0, cut);
  const hasQuery = queryIdx !== -1 && (hashIdx === -1 || queryIdx < hashIdx);
  const hasHash = hashIdx !== -1;
  return `${base}${hasQuery ? '?...' : ''}${hasHash ? '#...' : ''}`;
}

function isIdentStart(code: number): boolean {
  return (
    (code >= 0x41 && code <= 0x5a)
    || (code >= 0x61 && code <= 0x7a)
    || code === 0x5f
    || code >= 0x80
  );
}

function isIdentChar(code: number): boolean {
  return (
    isIdentStart(code) || (code >= 0x30 && code <= 0x39) || code === 0x2d
  );
}

function startsValidEscape(css: string, i: number, end: number): boolean {
  return (
    i + 1 < end
    && css.charCodeAt(i) === 0x5c
    && !isNewline(css.charCodeAt(i + 1))
  );
}

function startsIdentSequence(css: string, i: number, end: number): boolean {
  if (i >= end) return false;
  const c0 = css.charCodeAt(i);
  if (isIdentStart(c0) || startsValidEscape(css, i, end)) return true;
  if (c0 === 0x2d && i + 1 < end) {
    const c1 = css.charCodeAt(i + 1);
    return (
      c1 === 0x2d || isIdentStart(c1) || startsValidEscape(css, i + 1, end)
    );
  }
  return false;
}

function consumeEscape(
  css: string,
  i: number,
  end: number,
): { value: string; next: number } {
  let j = i + 1;
  if (isHexDigit(css.charCodeAt(j))) {
    const hexStart = j;
    const hexLimit = Math.min(end, j + 6);
    while (j < hexLimit && isHexDigit(css.charCodeAt(j))) {
      j++;
    }
    const cp = Number.parseInt(css.slice(hexStart, j), 16);
    if (j < end && isWhitespace(css.charCodeAt(j))) {
      if (
        css.charCodeAt(j) === 0x0d
        && j + 1 < end
        && css.charCodeAt(j + 1) === 0x0a
      ) {
        j += 2;
      } else {
        j++;
      }
    }
    const value = cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)
      ? '\uFFFD'
      : String.fromCodePoint(cp);
    return { value, next: j };
  }
  const cp = css.codePointAt(j)!;
  return {
    value: String.fromCodePoint(cp),
    next: j + (cp > 0xffff ? 2 : 1),
  };
}

function consumeIdent(
  css: string,
  i: number,
  end: number,
): { value: string; next: number } {
  let value = '';
  let j = i;
  while (j < end) {
    const code = css.charCodeAt(j);
    if (isIdentChar(code)) {
      const cp = css.codePointAt(j)!;
      value += String.fromCodePoint(cp);
      j += cp > 0xffff ? 2 : 1;
    } else if (startsValidEscape(css, j, end)) {
      const escaped = consumeEscape(css, j, end);
      value += escaped.value;
      j = escaped.next;
    } else {
      break;
    }
  }
  return { value, next: j };
}

function consumeString(
  css: string,
  i: number,
  end: number,
): { value: string; next: number } {
  const quote = css.charCodeAt(i);
  let j = i + 1;
  let value = '';
  while (j < end) {
    const code = css.charCodeAt(j);
    if (code === quote) {
      return { value, next: j + 1 };
    }
    if (isNewline(code)) {
      // Unescaped newline terminates a bad-string token without consuming it.
      return { value, next: j };
    }
    if (code === 0x5c) {
      if (j + 1 >= end) {
        return { value, next: end };
      }
      if (isNewline(css.charCodeAt(j + 1))) {
        if (
          css.charCodeAt(j + 1) === 0x0d
          && j + 2 < end
          && css.charCodeAt(j + 2) === 0x0a
        ) {
          j += 3;
        } else {
          j += 2;
        }
        continue;
      }
      const escaped = consumeEscape(css, j, end);
      value += escaped.value;
      j = escaped.next;
      continue;
    }
    const cp = css.codePointAt(j)!;
    value += String.fromCodePoint(cp);
    j += cp > 0xffff ? 2 : 1;
  }
  return { value, next: end };
}

function skipAsciiWhitespace(css: string, i: number, end: number): number {
  let j = i;
  while (j < end && isWhitespace(css.charCodeAt(j))) j++;
  return j;
}

function skipBalancedParens(css: string, i: number, end: number): number {
  let j = i;
  let depth = 1;
  while (j < end) {
    const code = css.charCodeAt(j);
    if (code === 0x2f && j + 1 < end && css.charCodeAt(j + 1) === 0x2a) {
      const close = css.indexOf('*/', j + 2);
      j = close === -1 || close + 2 > end ? end : close + 2;
      continue;
    }
    if (code === 0x22 || code === 0x27) {
      j = consumeString(css, j, end).next;
      continue;
    }
    if (startsValidEscape(css, j, end)) {
      j = consumeEscape(css, j, end).next;
      continue;
    }
    if (code === 0x28) {
      depth++;
    } else if (code === 0x29) {
      depth--;
      if (depth === 0) return j + 1;
    }
    j++;
  }
  return end;
}

function parseUrlValue(
  css: string,
  i: number,
  end: number,
): { value: string; next: number } {
  // Per CSS Syntax Level 3 §4.3.6, only ASCII whitespace precedes a quoted
  // string inside url(...); unquoted /* is part of the URL token, not a comment.
  let j = skipAsciiWhitespace(css, i, end);
  if (j < end && (css.charCodeAt(j) === 0x22 || css.charCodeAt(j) === 0x27)) {
    const str = consumeString(css, j, end);
    const next = skipBalancedParens(css, str.next, end);
    return {
      value: trimCssWhitespace(str.value),
      next,
    };
  }
  let value = '';
  while (j < end) {
    const code = css.charCodeAt(j);
    if (code === 0x29) {
      return { value: trimCssWhitespace(value), next: j + 1 };
    }
    if (startsValidEscape(css, j, end)) {
      const escaped = consumeEscape(css, j, end);
      value += escaped.value;
      j = escaped.next;
      continue;
    }
    const cp = css.codePointAt(j)!;
    value += String.fromCodePoint(cp);
    j += cp > 0xffff ? 2 : 1;
  }
  return { value: trimCssWhitespace(value), next: end };
}

/**
 * Checks whether external stylesheet text contains `@import` or a relative
 * `url(...)` / `image-set(...)` whose base URL would be lost when inlined.
 */
export function findUnresolvedExternalCSSReference(
  css: string,
): UnresolvedExternalCSSReference | undefined {
  const end = css.length;
  // Single-pass explicit context stack avoids recursion and quadratic rescans.
  const parenContext: Array<'image-set' | 'other'> = [];
  let i = 0;

  while (i < end) {
    const code = css.charCodeAt(i);
    // Skip CSS comments.
    if (code === 0x2f && i + 1 < end && css.charCodeAt(i + 1) === 0x2a) {
      const close = css.indexOf('*/', i + 2);
      i = close === -1 || close + 2 > end ? end : close + 2;
      continue;
    }
    // Consume quoted strings (and inspect top-level strings inside image-set()).
    if (code === 0x22 || code === 0x27) {
      const str = consumeString(css, i, end);
      if (parenContext.at(-1) === 'image-set') {
        const value = trimCssWhitespace(str.value);
        if (!isAbsoluteCssUrl(value)) {
          return {
            kind: 'relative-url',
            ref: `image-set(${sanitizeDiagnosticCssRef(value)})`,
          };
        }
      }
      i = str.next;
      continue;
    }
    // Detect @import at-keyword (including escaped spellings like @\69mport).
    if (code === 0x40) {
      if (startsIdentSequence(css, i + 1, end)) {
        const ident = consumeIdent(css, i + 1, end);
        if (ident.value.toLowerCase() === 'import') {
          return { kind: 'import' };
        }
        i = ident.next;
        continue;
      }
      i++;
      continue;
    }
    // Detect url(...), image-set(...), and dynamic var(...) inside image-set(...).
    if (startsIdentSequence(css, i, end)) {
      const ident = consumeIdent(css, i, end);
      if (ident.next < end && css.charCodeAt(ident.next) === 0x28) {
        const name = ident.value.toLowerCase();
        if (name === 'url') {
          const parsed = parseUrlValue(css, ident.next + 1, end);
          if (!isAbsoluteCssUrl(parsed.value)) {
            return {
              kind: 'relative-url',
              ref: `url(${sanitizeDiagnosticCssRef(parsed.value)})`,
            };
          }
          i = parsed.next;
          continue;
        }
        if (name === 'image-set' || name === '-webkit-image-set') {
          parenContext.push('image-set');
          i = ident.next + 1;
          continue;
        }
        if (name === 'var' && parenContext.at(-1) === 'image-set') {
          return { kind: 'relative-url', ref: 'image-set(var(...))' };
        }
        parenContext.push('other');
        i = ident.next + 1;
        continue;
      }
      i = ident.next;
      continue;
    }
    // Consume standalone escapes outside strings (e.g. \') so they never open a string.
    if (startsValidEscape(css, i, end)) {
      i = consumeEscape(css, i, end).next;
      continue;
    }
    if (code === 0x28) {
      parenContext.push('other');
    } else if (code === 0x29 && parenContext.length > 0) {
      parenContext.pop();
    }
    i++;
  }
  return undefined;
}
