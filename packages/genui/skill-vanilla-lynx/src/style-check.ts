// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { CheckIssue } from './type-check.js';

declare const __LYNX_CSS_PROPERTIES__: readonly string[];

const LYNX_CSS_PROPERTY_SET: ReadonlySet<string> = new Set(
  __LYNX_CSS_PROPERTIES__,
);

const UNKNOWN_PROPERTY_HINTS = new Map<string, string>([
  [
    'lines',
    'Use the `text-maxline` attribute on `<text>` (for example `<text text-maxline="2">`) with `text-overflow: ellipsis` instead of CSS `lines`.',
  ],
  [
    '-webkit-line-clamp',
    'Use the `text-maxline` attribute on `<text>` (for example `<text text-maxline="2">`) with `text-overflow: ellipsis` instead of `-webkit-line-clamp`.',
  ],
  [
    'line-clamp',
    'Use the `text-maxline` attribute on `<text>` (for example `<text text-maxline="2">`) with `text-overflow: ellipsis` instead of `line-clamp`.',
  ],
  [
    '-webkit-box-orient',
    'Remove `-webkit-box-orient`; use `flex-direction` for flex containers or `<text text-maxline="N">` for multi-line text truncation.',
  ],
  [
    'object-fit',
    'Use the `mode` attribute on `<image>` (for example `mode="aspectFill"` or `mode="aspectFit"`) instead of CSS `object-fit`.',
  ],
  [
    'object-position',
    'Wrap `<image>` in an `overflow: hidden` container or use `<image mode="...">` instead of CSS `object-position`.',
  ],
  [
    'text-transform',
    'Emit the final text casing directly; Lynx CSS does not support `text-transform`.',
  ],
  [
    'backdrop-filter',
    'Use a solid or translucent `background-color` instead of `backdrop-filter`.',
  ],
  [
    'inset',
    'Use explicit `top`, `right`, `bottom`, and `left` properties instead of `inset`.',
  ],
]);

function getUnknownPropertyHint(lowerProp: string): string {
  return (
    UNKNOWN_PROPERTY_HINTS.get(lowerProp)
      ?? `Remove \`${lowerProp}\` or replace it with a Lynx-supported CSS property; unknown CSS properties can cause native \`.lynxml\` decoding to fail.`
  );
}

type TokenKind =
  | 'ident'
  | 'at-keyword'
  | 'function'
  | 'string'
  | 'url'
  | 'percentage'
  | 'number'
  | 'colon'
  | 'semicolon'
  | 'comma'
  | 'lbrace'
  | 'rbrace'
  | 'lparen'
  | 'rparen'
  | 'lbracket'
  | 'rbracket'
  | 'whitespace'
  | 'delim';

interface CssToken {
  kind: TokenKind;
  offset: number;
  end: number;
  /** Unescaped value for ident/at-keyword/function/string, or raw text for others. */
  value: string;
  numericValue?: number;
}

type ReportFn = (localOffset: number, message: string, hint?: string) => void;

function isWhitespaceCode(code: number): boolean {
  return (
    code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d
    || code === 0x0c
  );
}

function isDigitCode(code: number): boolean {
  return code >= 0x30 && code <= 0x39;
}

function isHexCode(code: number): boolean {
  return (
    isDigitCode(code)
    || (code >= 0x41 && code <= 0x46)
    || (code >= 0x61 && code <= 0x66)
  );
}

function isIdentStartCode(code: number): boolean {
  return (
    (code >= 0x61 && code <= 0x7a)
    || (code >= 0x41 && code <= 0x5a)
    || code === 0x5f
    || code >= 0x80
  );
}

function isIdentCode(code: number): boolean {
  return isIdentStartCode(code) || isDigitCode(code) || code === 0x2d;
}

function isValidEscapeAt(source: string, index: number): boolean {
  if (source.charCodeAt(index) !== 0x5c || index + 1 >= source.length) {
    return false;
  }
  const next = source.charCodeAt(index + 1);
  return next !== 0x0a && next !== 0x0d && next !== 0x0c;
}

function startsIdentSequence(source: string, index: number): boolean {
  if (index >= source.length) return false;
  const first = source.charCodeAt(index);
  if (first === 0x2d) {
    if (index + 1 >= source.length) return false;
    const second = source.charCodeAt(index + 1);
    return (
      isIdentStartCode(second)
      || second === 0x2d
      || isValidEscapeAt(source, index + 1)
    );
  }
  return isIdentStartCode(first) || isValidEscapeAt(source, index);
}

function startsNumber(source: string, index: number): boolean {
  if (index >= source.length) return false;
  const first = source.charCodeAt(index);
  if (isDigitCode(first)) return true;
  if (first === 0x2e) {
    return index + 1 < source.length
      && isDigitCode(source.charCodeAt(index + 1));
  }
  if (first === 0x2b || first === 0x2d) {
    if (index + 1 >= source.length) return false;
    const second = source.charCodeAt(index + 1);
    if (isDigitCode(second)) return true;
    return (
      second === 0x2e
      && index + 2 < source.length
      && isDigitCode(source.charCodeAt(index + 2))
    );
  }
  return false;
}

function consumeEscape(
  source: string,
  pos: number,
): { ch: string; nextPos: number } {
  // Assumes `source[pos] === '\\'` and `pos + 1 < source.length`.
  const nextPos = pos + 1;
  if (isHexCode(source.charCodeAt(nextPos))) {
    let hexEnd = nextPos;
    while (
      hexEnd < source.length
      && hexEnd - nextPos < 6
      && isHexCode(source.charCodeAt(hexEnd))
    ) {
      hexEnd += 1;
    }
    const codePoint = Number.parseInt(source.slice(nextPos, hexEnd), 16);
    let afterHex = hexEnd;
    if (afterHex < source.length) {
      const ws = source.charCodeAt(afterHex);
      if (ws === 0x0d && source.charCodeAt(afterHex + 1) === 0x0a) {
        afterHex += 2;
      } else if (isWhitespaceCode(ws)) {
        afterHex += 1;
      }
    }
    const valid = codePoint === 0 || codePoint > 0x10ffff
        || (codePoint >= 0xd800 && codePoint <= 0xdfff)
      ? '\uFFFD'
      : String.fromCodePoint(codePoint);
    return { ch: valid, nextPos: afterHex };
  }
  return { ch: source[nextPos]!, nextPos: nextPos + 1 };
}

function consumeIdent(
  source: string,
  start: number,
): { value: string; nextPos: number } {
  let pos = start;
  let value = '';
  while (pos < source.length) {
    const code = source.charCodeAt(pos);
    if (isIdentCode(code)) {
      value += source[pos]!;
      pos += 1;
    } else if (isValidEscapeAt(source, pos)) {
      const escaped = consumeEscape(source, pos);
      value += escaped.ch;
      pos = escaped.nextPos;
    } else {
      break;
    }
  }
  return { value, nextPos: pos };
}

function consumeNumber(
  source: string,
  start: number,
): { raw: string; nextPos: number } {
  let pos = start;
  if (source[pos] === '+' || source[pos] === '-') pos += 1;
  while (pos < source.length && isDigitCode(source.charCodeAt(pos))) pos += 1;
  if (
    source[pos] === '.'
    && pos + 1 < source.length
    && isDigitCode(source.charCodeAt(pos + 1))
  ) {
    pos += 2;
    while (pos < source.length && isDigitCode(source.charCodeAt(pos))) pos += 1;
  }
  if (source[pos] === 'e' || source[pos] === 'E') {
    let expPos = pos + 1;
    if (source[expPos] === '+' || source[expPos] === '-') expPos += 1;
    if (expPos < source.length && isDigitCode(source.charCodeAt(expPos))) {
      pos = expPos + 1;
      while (pos < source.length && isDigitCode(source.charCodeAt(pos))) {
        pos += 1;
      }
    }
  }
  return { raw: source.slice(start, pos), nextPos: pos };
}

function tokenizeCss(
  source: string,
  locationLabel: string,
  report: ReportFn,
): CssToken[] {
  const tokens: CssToken[] = [];
  const len = source.length;
  let pos = 0;

  while (pos < len) {
    const code = source.charCodeAt(pos);

    if (isWhitespaceCode(code)) {
      const start = pos;
      pos += 1;
      while (pos < len && isWhitespaceCode(source.charCodeAt(pos))) pos += 1;
      tokens.push({ kind: 'whitespace', offset: start, end: pos, value: ' ' });
      continue;
    }

    if (code === 0x2f && source.charCodeAt(pos + 1) === 0x2a) {
      const close = source.indexOf('*/', pos + 2);
      if (close === -1) {
        report(pos, `Unclosed CSS comment in ${locationLabel}.`);
        break;
      }
      pos = close + 2;
      continue;
    }

    if (code === 0x22 || code === 0x27) {
      const quote = code;
      const start = pos;
      pos += 1;
      let value = '';
      let closed = false;
      while (pos < len) {
        const sc = source.charCodeAt(pos);
        if (sc === quote) {
          pos += 1;
          closed = true;
          break;
        }
        if (sc === 0x0a || sc === 0x0d || sc === 0x0c) {
          break;
        }
        if (sc === 0x5c) {
          if (pos + 1 >= len) break;
          const next = source.charCodeAt(pos + 1);
          if (next === 0x0d && source.charCodeAt(pos + 2) === 0x0a) {
            pos += 3;
            continue;
          }
          if (next === 0x0a || next === 0x0d || next === 0x0c) {
            pos += 2;
            continue;
          }
          const escaped = consumeEscape(source, pos);
          value += escaped.ch;
          pos = escaped.nextPos;
          continue;
        }
        value += source[pos]!;
        pos += 1;
      }
      if (!closed) {
        report(start, `Unclosed CSS string literal in ${locationLabel}.`);
      }
      tokens.push({ kind: 'string', offset: start, end: pos, value });
      continue;
    }

    if (code === 0x40 && startsIdentSequence(source, pos + 1)) {
      const start = pos;
      const ident = consumeIdent(source, pos + 1);
      pos = ident.nextPos;
      tokens.push({
        kind: 'at-keyword',
        offset: start,
        end: pos,
        value: ident.value,
      });
      continue;
    }

    if (startsNumber(source, pos)) {
      const start = pos;
      const num = consumeNumber(source, pos);
      pos = num.nextPos;
      if (source.charCodeAt(pos) === 0x25) {
        pos += 1;
        tokens.push({
          kind: 'percentage',
          offset: start,
          end: pos,
          value: `${num.raw}%`,
          numericValue: Number(num.raw),
        });
      } else {
        tokens.push({
          kind: 'number',
          offset: start,
          end: pos,
          value: num.raw,
          numericValue: Number(num.raw),
        });
      }
      continue;
    }

    if (startsIdentSequence(source, pos)) {
      const start = pos;
      const ident = consumeIdent(source, pos);
      pos = ident.nextPos;
      if (source.charCodeAt(pos) === 0x28) {
        pos += 1;
        // Handle CSS unquoted url(...) tokens (where `/*` or `\(` are URL chars).
        if (ident.value.toLowerCase() === 'url') {
          let look = pos;
          while (look < len && isWhitespaceCode(source.charCodeAt(look))) {
            look += 1;
          }
          const firstNonWs = look < len ? source.charCodeAt(look) : -1;
          if (firstNonWs !== 0x22 && firstNonWs !== 0x27) {
            pos = look;
            let urlValue = '';
            let closed = false;
            while (pos < len) {
              const uc = source.charCodeAt(pos);
              if (uc === 0x29) {
                pos += 1;
                closed = true;
                break;
              }
              if (isWhitespaceCode(uc)) {
                while (pos < len && isWhitespaceCode(source.charCodeAt(pos))) {
                  pos += 1;
                }
                if (source.charCodeAt(pos) === 0x29) {
                  pos += 1;
                  closed = true;
                }
                break;
              }
              if (uc === 0x22 || uc === 0x27 || uc === 0x28) {
                break;
              }
              if (uc === 0x5c) {
                if (isValidEscapeAt(source, pos)) {
                  const escaped = consumeEscape(source, pos);
                  urlValue += escaped.ch;
                  pos = escaped.nextPos;
                  continue;
                }
                break;
              }
              urlValue += source[pos]!;
              pos += 1;
            }
            if (!closed) {
              report(
                start,
                `Unclosed or malformed \`url(...)\` in ${locationLabel}.`,
              );
              while (
                pos < len && source.charCodeAt(pos) !== 0x29
                && source.charCodeAt(pos) !== 0x3b
                && source.charCodeAt(pos) !== 0x7d
              ) {
                pos += 1;
              }
              if (source.charCodeAt(pos) === 0x29) pos += 1;
            }
            tokens.push({
              kind: 'url',
              offset: start,
              end: pos,
              value: urlValue,
            });
            continue;
          }
        }
        tokens.push({
          kind: 'function',
          offset: start,
          end: pos,
          value: ident.value,
        });
      } else {
        tokens.push({
          kind: 'ident',
          offset: start,
          end: pos,
          value: ident.value,
        });
      }
      continue;
    }

    const start = pos;
    pos += 1;
    switch (code) {
      case 0x3a:
        tokens.push({ kind: 'colon', offset: start, end: pos, value: ':' });
        break;
      case 0x3b:
        tokens.push({ kind: 'semicolon', offset: start, end: pos, value: ';' });
        break;
      case 0x2c:
        tokens.push({ kind: 'comma', offset: start, end: pos, value: ',' });
        break;
      case 0x7b:
        tokens.push({ kind: 'lbrace', offset: start, end: pos, value: '{' });
        break;
      case 0x7d:
        tokens.push({ kind: 'rbrace', offset: start, end: pos, value: '}' });
        break;
      case 0x28:
        tokens.push({ kind: 'lparen', offset: start, end: pos, value: '(' });
        break;
      case 0x29:
        tokens.push({ kind: 'rparen', offset: start, end: pos, value: ')' });
        break;
      case 0x5b:
        tokens.push({ kind: 'lbracket', offset: start, end: pos, value: '[' });
        break;
      case 0x5d:
        tokens.push({ kind: 'rbracket', offset: start, end: pos, value: ']' });
        break;
      default:
        tokens.push({
          kind: 'delim',
          offset: start,
          end: pos,
          value: source[start]!,
        });
        break;
    }
  }

  return tokens;
}

class TokenCursor {
  index = 0;

  constructor(
    readonly tokens: CssToken[],
    readonly sourceLength: number,
    readonly locationLabel: string,
    readonly report: ReportFn,
  ) {}

  get atEnd(): boolean {
    return this.index >= this.tokens.length;
  }

  peek(ahead = 0): CssToken | undefined {
    return this.tokens[this.index + ahead];
  }

  next(): CssToken | undefined {
    const tok = this.tokens[this.index];
    if (tok !== undefined) this.index += 1;
    return tok;
  }

  skipWhitespace(): void {
    while (this.peek()?.kind === 'whitespace') {
      this.index += 1;
    }
  }

  currentOffset(): number {
    return this.peek()?.offset ?? this.sourceLength;
  }

  skipBalancedBlock(): boolean {
    const open = this.peek();
    if (open?.kind !== 'lbrace') return true;
    this.index += 1;
    let depth = 1;
    while (!this.atEnd) {
      const tok = this.next()!;
      if (tok.kind === 'lbrace') depth += 1;
      else if (tok.kind === 'rbrace') {
        depth -= 1;
        if (depth === 0) return true;
      }
    }
    this.report(open.offset, `Unclosed CSS block in ${this.locationLabel}.`);
    return false;
  }
}

function validateSimpleSelectorTokens(
  selectorTokens: CssToken[],
  selectorOffset: number,
  cursor: TokenCursor,
): void {
  const nonWs = selectorTokens.filter((t) => t.kind !== 'whitespace');
  if (nonWs.length === 0) {
    cursor.report(
      selectorOffset,
      `Expected a CSS selector before \`{\` in ${cursor.locationLabel}.`,
    );
    return;
  }

  // Validate comma-separated selector list, balanced ()/[], no empty groups,
  // no dangling combinators, and valid `.ident` / `#ident` / `:ident` tails.
  let parenDepth = 0;
  let bracketDepth = 0;
  let groupTokens: CssToken[] = [];

  const checkGroup = (group: CssToken[], groupOffset: number): boolean => {
    const trimmed = group.filter((t) => t.kind !== 'whitespace');
    if (trimmed.length === 0) {
      cursor.report(
        groupOffset,
        `Invalid selector syntax in ${cursor.locationLabel}.`,
      );
      return false;
    }
    const first = trimmed[0]!;
    const last = trimmed[trimmed.length - 1]!;
    const isCombinator = (t: CssToken): boolean =>
      t.kind === 'delim'
      && (t.value === '>' || t.value === '+' || t.value === '~');
    if (isCombinator(first) || isCombinator(last)) {
      cursor.report(
        isCombinator(first) ? first.offset : last.offset,
        `Invalid selector syntax in ${cursor.locationLabel}.`,
      );
      return false;
    }
    let pd = 0;
    let bd = 0;
    for (let i = 0; i < group.length; i += 1) {
      const tok = group[i]!;
      if (tok.kind === 'lparen' || tok.kind === 'function') pd += 1;
      else if (tok.kind === 'rparen') {
        if (pd === 0) {
          cursor.report(
            tok.offset,
            `Unexpected \`)\` in CSS selector in ${cursor.locationLabel}.`,
          );
          return false;
        }
        pd -= 1;
      } else if (tok.kind === 'lbracket') bd += 1;
      else if (tok.kind === 'rbracket') {
        if (bd === 0) {
          cursor.report(
            tok.offset,
            `Unexpected \`]\` in CSS selector in ${cursor.locationLabel}.`,
          );
          return false;
        }
        bd -= 1;
      } else if (pd === 0 && bd === 0) {
        if (tok.kind === 'delim' && (tok.value === '.' || tok.value === '#')) {
          const next = group[i + 1];
          if (next?.kind !== 'ident') {
            cursor.report(
              tok.offset,
              `Invalid selector syntax in ${cursor.locationLabel}.`,
            );
            return false;
          }
        } else if (tok.kind === 'colon') {
          const next = group[i + 1];
          if (
            next?.kind !== 'ident'
            && next?.kind !== 'function'
            && next?.kind !== 'colon'
          ) {
            cursor.report(
              tok.offset,
              `Invalid selector syntax in ${cursor.locationLabel}.`,
            );
            return false;
          }
        } else if (isCombinator(tok)) {
          let prevNonWs: CssToken | undefined;
          for (let j = i - 1; j >= 0; j -= 1) {
            if (group[j]!.kind !== 'whitespace') {
              prevNonWs = group[j];
              break;
            }
          }
          if (prevNonWs !== undefined && isCombinator(prevNonWs)) {
            cursor.report(
              tok.offset,
              `Invalid selector syntax in ${cursor.locationLabel}.`,
            );
            return false;
          }
        } else if (tok.kind === 'semicolon' || tok.kind === 'at-keyword') {
          cursor.report(
            tok.offset,
            `Invalid selector syntax in ${cursor.locationLabel}.`,
          );
          return false;
        }
      }
    }
    if (pd > 0 || bd > 0) {
      cursor.report(
        groupOffset,
        `Unclosed delimiter in CSS selector in ${cursor.locationLabel}.`,
      );
      return false;
    }
    return true;
  };

  let groupOffset = selectorOffset;
  for (const tok of selectorTokens) {
    if (tok.kind === 'lparen' || tok.kind === 'function') parenDepth += 1;
    else if (tok.kind === 'rparen' && parenDepth > 0) parenDepth -= 1;
    else if (tok.kind === 'lbracket') bracketDepth += 1;
    else if (tok.kind === 'rbracket' && bracketDepth > 0) bracketDepth -= 1;

    if (tok.kind === 'comma' && parenDepth === 0 && bracketDepth === 0) {
      if (!checkGroup(groupTokens, groupOffset)) return;
      groupTokens = [];
      groupOffset = tok.end;
      continue;
    }
    groupTokens.push(tok);
  }
  checkGroup(groupTokens, groupOffset);
}

function validateDeclarationList(
  cursor: TokenCursor,
  stopAtCloseBrace: boolean,
): void {
  while (!cursor.atEnd) {
    cursor.skipWhitespace();
    const tok = cursor.peek();
    if (tok === undefined) break;

    if (tok.kind === 'semicolon') {
      cursor.next();
      continue;
    }
    if (tok.kind === 'rbrace') {
      if (stopAtCloseBrace) {
        cursor.next();
        return;
      }
      cursor.report(tok.offset, `Unexpected \`}\` in ${cursor.locationLabel}.`);
      cursor.next();
      continue;
    }

    const propStart = tok.offset;
    if (tok.kind !== 'ident') {
      cursor.report(
        propStart,
        `Expected a CSS property name in ${cursor.locationLabel}.`,
      );
      while (!cursor.atEnd) {
        const rc = cursor.peek()!;
        if (rc.kind === 'semicolon') {
          cursor.next();
          break;
        }
        if (stopAtCloseBrace && rc.kind === 'rbrace') break;
        if (rc.kind === 'lbrace') {
          if (!cursor.skipBalancedBlock()) return;
          break;
        }
        cursor.next();
      }
      continue;
    }

    const propToken = cursor.next()!;
    const rawProp = propToken.value;
    const isCustomProp = rawProp.startsWith('--');

    cursor.skipWhitespace();
    const afterProp = cursor.peek();
    if (afterProp?.kind !== 'colon') {
      if (afterProp?.kind === 'lbrace') {
        cursor.report(
          propStart,
          `Nested CSS rules are not supported in ${cursor.locationLabel}.`,
          'Write flat top-level class rules instead of nested CSS blocks.',
        );
        if (!cursor.skipBalancedBlock()) return;
        continue;
      }
      cursor.report(
        afterProp?.offset ?? propStart,
        `Expected \`:\` after CSS property \`${rawProp}\` in ${cursor.locationLabel}.`,
      );
      while (!cursor.atEnd) {
        const rc = cursor.peek()!;
        if (rc.kind === 'semicolon') {
          cursor.next();
          break;
        }
        if (stopAtCloseBrace && rc.kind === 'rbrace') break;
        if (rc.kind === 'lbrace') {
          if (!cursor.skipBalancedBlock()) return;
          break;
        }
        cursor.next();
      }
      continue;
    }

    cursor.next(); // consume `:`
    const valueStart = cursor.currentOffset();
    const valueTokens: CssToken[] = [];
    const openStack: Array<
      { kind: 'paren' | 'bracket' | 'brace'; offset: number }
    > = [];
    let nestedRuleInStandardProp = false;
    let unbalancedClose: CssToken | undefined;

    while (!cursor.atEnd) {
      const vt = cursor.peek()!;
      if (openStack.length === 0) {
        if (vt.kind === 'semicolon') {
          break;
        }
        if (vt.kind === 'rbrace') {
          if (stopAtCloseBrace) break;
          unbalancedClose = cursor.next();
          break;
        }
        if (vt.kind === 'lbrace' && !isCustomProp) {
          nestedRuleInStandardProp = true;
          break;
        }
      }

      cursor.next();
      if (vt.kind === 'lparen' || vt.kind === 'function') {
        openStack.push({ kind: 'paren', offset: vt.offset });
      } else if (vt.kind === 'rparen') {
        if (openStack[openStack.length - 1]?.kind === 'paren') {
          openStack.pop();
        } else {
          unbalancedClose = vt;
        }
      } else if (vt.kind === 'lbracket') {
        openStack.push({ kind: 'bracket', offset: vt.offset });
      } else if (vt.kind === 'rbracket') {
        if (openStack[openStack.length - 1]?.kind === 'bracket') {
          openStack.pop();
        } else {
          unbalancedClose = vt;
        }
      } else if (vt.kind === 'lbrace') {
        openStack.push({ kind: 'brace', offset: vt.offset });
      } else if (vt.kind === 'rbrace') {
        if (openStack[openStack.length - 1]?.kind === 'brace') {
          openStack.pop();
        } else {
          unbalancedClose = vt;
        }
      }
      valueTokens.push(vt);
    }

    if (nestedRuleInStandardProp) {
      cursor.report(
        propStart,
        `Nested CSS rules are not supported in ${cursor.locationLabel}.`,
        'Write flat top-level class rules instead of nested CSS blocks.',
      );
      if (!cursor.skipBalancedBlock()) return;
      continue;
    }

    if (openStack.length > 0) {
      const unclosed = openStack[openStack.length - 1]!;
      let label = 'brace `{`';
      if (unclosed.kind === 'paren') label = 'parenthesis `(`';
      else if (unclosed.kind === 'bracket') label = 'bracket `[`';
      cursor.report(
        unclosed.offset,
        `Unclosed ${label} in CSS value for \`${rawProp}\` in ${cursor.locationLabel}.`,
      );
    } else if (unbalancedClose !== undefined) {
      cursor.report(
        unbalancedClose.offset,
        `Unexpected \`${unbalancedClose.value}\` in CSS value for \`${rawProp}\` in ${cursor.locationLabel}.`,
      );
    }

    // Strip trailing `!important` tokens cleanly without regex backtracking.
    const nonWsValue = valueTokens.filter((t) => t.kind !== 'whitespace');
    let effectiveLen = nonWsValue.length;
    if (
      effectiveLen >= 2
      && nonWsValue[effectiveLen - 1]!.kind === 'ident'
      && nonWsValue[effectiveLen - 1]!.value.toLowerCase() === 'important'
      && nonWsValue[effectiveLen - 2]!.kind === 'delim'
      && nonWsValue[effectiveLen - 2]!.value === '!'
    ) {
      effectiveLen -= 2;
    }

    if (effectiveLen === 0) {
      cursor.report(
        valueStart,
        `Expected a CSS value for property \`${rawProp}\` in ${cursor.locationLabel}.`,
      );
    } else if (!isCustomProp) {
      const lowerProp = rawProp.toLowerCase();
      if (!LYNX_CSS_PROPERTY_SET.has(lowerProp)) {
        cursor.report(
          propStart,
          `Unknown Lynx CSS property \`${rawProp}\` in ${cursor.locationLabel}.`,
          getUnknownPropertyHint(lowerProp),
        );
      }
    }

    if (cursor.peek()?.kind === 'semicolon') {
      cursor.next();
    }
  }

  if (stopAtCloseBrace) {
    cursor.report(
      cursor.sourceLength,
      `Unclosed CSS declaration block in ${cursor.locationLabel}.`,
    );
  }
}

function validateKeyframeSelectorTokens(
  tokens: CssToken[],
  selectorOffset: number,
  cursor: TokenCursor,
): boolean {
  const nonWs = tokens.filter((t) => t.kind !== 'whitespace');
  if (nonWs.length === 0) {
    cursor.report(
      selectorOffset,
      `Invalid keyframe selector in ${cursor.locationLabel}.`,
    );
    return false;
  }
  let expectStop = true;
  for (const tok of nonWs) {
    if (expectStop) {
      const validIdent = tok.kind === 'ident'
        && (tok.value.toLowerCase() === 'from'
          || tok.value.toLowerCase() === 'to');
      const validPct = tok.kind === 'percentage'
        && tok.numericValue !== undefined
        && Number.isFinite(tok.numericValue)
        && tok.numericValue >= 0
        && tok.numericValue <= 100;
      if (!validIdent && !validPct) {
        cursor.report(
          tok.offset,
          `Invalid keyframe selector \`${tok.value}\` in ${cursor.locationLabel}.`,
          'Use `from`, `to`, or a percentage between `0%` and `100%` (comma-separated for multiple stops).',
        );
        return false;
      }
      expectStop = false;
    } else {
      if (tok.kind !== 'comma') {
        cursor.report(
          tok.offset,
          `Invalid keyframe selector in ${cursor.locationLabel}: expected \`,\` between stops.`,
        );
        return false;
      }
      expectStop = true;
    }
  }
  if (expectStop) {
    cursor.report(
      nonWs[nonWs.length - 1]!.offset,
      `Invalid keyframe selector in ${cursor.locationLabel}: trailing comma.`,
    );
    return false;
  }
  return true;
}

function parseKeyframesRule(cursor: TokenCursor, atOffset: number): void {
  cursor.skipWhitespace();
  const nameTok = cursor.peek();
  const validName = nameTok !== undefined
    && ((nameTok.kind === 'ident' && nameTok.value.length > 0)
      || (nameTok.kind === 'string' && nameTok.value.length > 0));
  if (!validName) {
    cursor.report(
      nameTok?.offset ?? atOffset,
      `Invalid \`@keyframes\` rule in ${cursor.locationLabel}: expected a non-empty name.`,
    );
    while (
      !cursor.atEnd && cursor.peek()!.kind !== 'lbrace'
      && cursor.peek()!.kind !== 'semicolon'
    ) {
      cursor.next();
    }
    if (cursor.peek()?.kind === 'lbrace') cursor.skipBalancedBlock();
    else if (cursor.peek()?.kind === 'semicolon') cursor.next();
    return;
  }

  cursor.next(); // consume keyframes name
  cursor.skipWhitespace();
  if (cursor.peek()?.kind !== 'lbrace') {
    cursor.report(
      cursor.currentOffset(),
      `Invalid \`@keyframes\` rule in ${cursor.locationLabel}: expected \`{\`.`,
    );
    return;
  }

  cursor.next(); // consume `{`
  while (!cursor.atEnd) {
    cursor.skipWhitespace();
    const tok = cursor.peek();
    if (tok === undefined) {
      cursor.report(
        atOffset,
        `Unclosed \`@keyframes\` block in ${cursor.locationLabel}.`,
      );
      return;
    }
    if (tok.kind === 'rbrace') {
      cursor.next();
      return;
    }
    const selOffset = tok.offset;
    const selTokens: CssToken[] = [];
    while (
      !cursor.atEnd && cursor.peek()!.kind !== 'lbrace'
      && cursor.peek()!.kind !== 'rbrace'
    ) {
      selTokens.push(cursor.next()!);
    }
    if (cursor.peek()?.kind !== 'lbrace') {
      cursor.report(
        selOffset,
        `Invalid keyframe selector in ${cursor.locationLabel}.`,
      );
      if (cursor.peek()?.kind === 'rbrace') cursor.next();
      return;
    }
    validateKeyframeSelectorTokens(selTokens, selOffset, cursor);
    cursor.next(); // consume `{`
    validateDeclarationList(cursor, true);
  }
  cursor.report(
    atOffset,
    `Unclosed \`@keyframes\` block in ${cursor.locationLabel}.`,
  );
}

function parseAtRule(cursor: TokenCursor): void {
  const atTok = cursor.next()!;
  const lowerName = atTok.value.toLowerCase();
  if (lowerName === 'keyframes') {
    parseKeyframesRule(cursor, atTok.offset);
    return;
  }
  cursor.report(
    atTok.offset,
    `Unsupported CSS at-rule \`@${atTok.value}\` in ${cursor.locationLabel}.`,
    `Native \`.lynxml\` \`<style>\` only supports \`@keyframes\`; remove \`@${atTok.value}\` (use \`vw\`/\`vh\`/\`rem\` or compute classes in \`<script>\` for responsive layouts).`,
  );
  while (!cursor.atEnd) {
    const tok = cursor.peek()!;
    if (tok.kind === 'semicolon') {
      cursor.next();
      return;
    }
    if (tok.kind === 'lbrace') {
      cursor.skipBalancedBlock();
      return;
    }
    cursor.next();
  }
}

function createStyleReporter(
  locationLabel: string,
  mapOffset: (localOffset: number) => { line: number; column: number },
  issues: CheckIssue[],
): ReportFn {
  return (localOffset, message, hint) => {
    const { line, column } = mapOffset(localOffset);
    const issue: CheckIssue = {
      line,
      column,
      code: 'style-error',
      message,
    };
    if (hint !== undefined) {
      issue.hint = hint;
    }
    void locationLabel;
    issues.push(issue);
  };
}

export function checkStyleBlock(
  css: string,
  contentStart: number,
  toLineColumn: (docOffset: number) => { line: number; column: number },
  issues: CheckIssue[],
): void {
  const locationLabel = '`<style>`';
  const report = createStyleReporter(
    locationLabel,
    (localOffset) => toLineColumn(contentStart + localOffset),
    issues,
  );
  const tokens = tokenizeCss(css, locationLabel, report);
  const cursor = new TokenCursor(tokens, css.length, locationLabel, report);

  while (!cursor.atEnd) {
    cursor.skipWhitespace();
    const tok = cursor.peek();
    if (tok === undefined) break;

    if (tok.kind === 'at-keyword') {
      parseAtRule(cursor);
      continue;
    }
    if (tok.kind === 'rbrace') {
      cursor.report(tok.offset, 'Unexpected `}` in `<style>`.');
      cursor.next();
      continue;
    }

    const selectorOffset = tok.offset;
    const selectorTokens: CssToken[] = [];
    while (
      !cursor.atEnd && cursor.peek()!.kind !== 'lbrace'
      && cursor.peek()!.kind !== 'rbrace'
    ) {
      selectorTokens.push(cursor.next()!);
    }

    if (cursor.peek()?.kind !== 'lbrace') {
      cursor.report(
        cursor.peek()?.offset ?? selectorOffset,
        'Expected `{` to open CSS rule block in `<style>`.',
      );
      if (cursor.peek()?.kind === 'rbrace') cursor.next();
      continue;
    }

    validateSimpleSelectorTokens(selectorTokens, selectorOffset, cursor);
    cursor.next(); // consume `{`
    validateDeclarationList(cursor, true);
  }
}

export function checkInlineStyleAttribute(
  styleValue: string,
  attrOffset: number,
  toLineColumn: (docOffset: number) => { line: number; column: number },
  issues: CheckIssue[],
): void {
  // Attribute-level diagnostics: `styleValue` is already entity-decoded by
  // `parseLynxXMLResources`, so reporting at `attrOffset` stays exact even
  // when HTML entities appear inside `style="..."`.
  const attrPos = toLineColumn(attrOffset);
  const locationLabel = 'inline `style` attribute';
  const report = createStyleReporter(locationLabel, () => attrPos, issues);
  const tokens = tokenizeCss(styleValue, locationLabel, report);
  const cursor = new TokenCursor(
    tokens,
    styleValue.length,
    locationLabel,
    report,
  );
  validateDeclarationList(cursor, false);
}
