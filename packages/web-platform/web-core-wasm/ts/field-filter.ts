// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What a text field's own rules take out of a text, computed on the page: the
// characters `type="number"` has none of, and the matches of `input-filter`.
//
// The rules are the engine's (`web-core-engine/src/lynx/text_field.rs`), which
// applies them to every value it is reported. The control asks here first, so
// that the browser never draws what the engine would take back
// (`text-control.ts`). The two have to agree, and where that is not certain the
// text is left as it is, for the engine to correct:
//
// - The engine reads a pattern as `regex-lite` does and the page has `RegExp`.
//   A pattern is rewritten token by token into one that means the same in
//   `RegExp`, with the flag `u`, so that a match is made of whole characters. A
//   pattern with a token that has no such form is left to the engine, and so is
//   one that `RegExp` refuses with that flag
//   (`docs/text-field.md`, "`RegExp` and `regex-lite`").
// - The engine applies its rules once to the text as typed. A text that they
//   would shorten again is not prefiltered, because the engine would shorten
//   the reported result.
//
// `maxlines` is not here: it needs the engine's layout. `maxlength` is the
// control's attribute, which the browser enforces; `cutToLimit` is what it
// leaves of an insertion, since the engine cuts before it filters.

/** A value and the caret in it, in UTF-16 units. */
export interface Edited {
  value: string;
  caret: number;
}

/** What the rules make of an edited value; `undefined` when they change nothing, or the engine has to say. */
export type FieldFilter = (edited: Edited) => Edited | undefined;

/** ASCII white space: what `\s` is to the engine. */
const SPACE = String.raw`\t\n\v\f\r `;

const TOKENS =
  /\\u[\da-fA-F]{4}|\\x[\da-fA-F]{2}|\\.|\(\?.?|\[\^?\]?|&&|--|~~|./gsu;

/** How many characters a pattern may repeat to, far below the size `regex-lite` refuses. */
const LARGEST = 100_000;

/** `pattern`, which the engine reads as `regex-lite`, as a `RegExp` that finds the same. */
export function enginePattern(pattern: string): RegExp | undefined {
  const size = [...pattern.matchAll(/\d+(?=\})/g)].reduce(
    (product, [count]) => product * Math.max(1, Number(count)),
    pattern.length,
  );
  if (size > LARGEST) return undefined;
  let source = '';
  let inClass = false;
  const groups: number[] = [];
  let closed: string | undefined;
  for (const [token] of pattern.matchAll(TOKENS)) {
    const translated = translate(token, inClass);
    if (translated === undefined) return undefined;
    if (closed !== undefined && /^[*+?{]$/.test(token) && canBeEmpty(closed)) {
      return undefined;
    }
    closed = undefined;
    if (!inClass && token.startsWith('(')) groups.push(source.length);
    source += translated;
    if (!inClass && token === ')') closed = source.slice(groups.pop());
    if (token.startsWith('[')) inClass = true;
    else if (token === ']') inClass = false;
  }
  try {
    return new RegExp(source, 'gu');
  } catch {
    return undefined;
  }
}

/** Whether a group can match nothing: of such a turn of a repetition, `RegExp` tries the next alternative and `regex-lite` ends. */
function canBeEmpty(group: string): boolean {
  try {
    return new RegExp(`^${group.replaceAll(String.raw`\b`, '')}$`, 'u').test(
      '',
    );
  } catch {
    return true;
  }
}

function translate(token: string, inClass: boolean): string | undefined {
  if (token.startsWith('\\')) return escape(token, inClass);
  if (token.startsWith('[')) {
    return inClass || token.endsWith(']') ? undefined : token;
  }
  if (inClass) return /^(?:&&|--|~~)$/.test(token) ? undefined : token;
  if (token === '.') return String.raw`[^\n]`;
  return token.startsWith('(?') && token !== '(?:' ? undefined : token;
}

function escape(token: string, inClass: boolean): string | undefined {
  if (/^\\u[dD][89a-fA-F]/.test(token)) return undefined;
  if (/^\\(?:[dDwWnrtvf]|u.{4}|x.{2})$/.test(token)) return token;
  if (token === String.raw`\s`) return inClass ? SPACE : `[${SPACE}]`;
  if (inClass) return punctuation(token);
  if (token === String.raw`\S`) return `[^${SPACE}]`;
  return token === String.raw`\b` ? token : punctuation(token);
}

/** An escaped punctuation character by its number, which the flag `u` takes for each of them. */
function punctuation(token: string): string | undefined {
  return /^\\[!-/:;=?@[-`{-~]$/.test(token)
    ? String.raw`\x${token.charCodeAt(1).toString(16)}`
    : undefined;
}

function without(refused: RegExp, { value, caret }: Edited): Edited {
  let kept = '';
  let at = 0;
  let before = caret;
  for (const { 0: found, index } of value.matchAll(refused)) {
    kept += value.slice(at, index);
    at = index + found.length;
    before -= Math.max(0, Math.min(at, caret) - index);
  }
  return { value: kept + value.slice(at), caret: before };
}

/** All but digits and the last full stop. */
const NOT_A_NUMBER = /[^\d.]|\.(?=[^]*\.)/gu;

/** The filter of a field that takes `number` alone and nothing `pattern` finds; `undefined` without a rule. */
export function fieldFilter(
  number: boolean,
  pattern: string | null,
): FieldFilter | undefined {
  const refused: RegExp[] = [];
  if (number) refused.push(NOT_A_NUMBER);
  if (pattern !== null) {
    const found = enginePattern(pattern);
    if (found !== undefined) refused.push(found);
  }
  if (refused.length === 0) return undefined;
  const apply = (edited: Edited): Edited =>
    refused.reduce((kept, rule) => without(rule, kept), edited);
  return (edited) => {
    const kept = apply(edited);
    return kept.value === edited.value
        || apply(kept).value !== kept.value
      ? undefined
      : kept;
  };
}

/** What a limit of `limit` units (none below 0) leaves of `text`, inserted where the value has `length` others. */
export function cutToLimit(
  text: string,
  length: number,
  limit: number,
): string {
  if (limit < 0 || length + text.length <= limit) return text;
  const cut = text.slice(0, Math.max(0, limit - length));
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}
