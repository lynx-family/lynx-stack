// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Reads what the engine's `matchedStyles` and `inspectorSheetRule` answer: one
// flat list of strings, described in `src/engine/inspect.rs`, which writes it.
// Nothing here checks the list, since the engine is its only writer.

export interface StyleDeclaration {
  name: string;
  value: string;
  important: boolean;
}

export interface MatchedSelector {
  text: string;
  matches: boolean;
}

export interface MatchedRule {
  origin: 'user-agent' | 'user' | 'author';
  /** The inspector sheet the rule is of, by its number, and the rule's index among the style rules there; none for a rule of any other sheet. */
  sheet: { number: number; index: number } | undefined;
  selectors: MatchedSelector[];
  declarations: StyleDeclaration[];
}

export interface MatchedStyles {
  inline: StyleDeclaration[];
  /** In cascade order, the weakest first. */
  rules: MatchedRule[];
}

function reader(fields: readonly string[]) {
  let at = 0;
  const take = (): string => fields[at++]!;
  const list = <T>(entry: () => T): T[] =>
    Array.from({ length: Number(take()) }, entry);
  const declaration = (): StyleDeclaration => ({
    name: take(),
    value: take(),
    important: take() === '1',
  });
  const selector = (): MatchedSelector => ({
    text: take(),
    matches: take() === '1',
  });
  return {
    take,
    declarations: () => list(declaration),
    selectors: () => list(selector),
    ended: () => at >= fields.length,
  };
}

/** The answer of `inspectorSheetRule`. */
export function readDeclarations(
  fields: readonly string[],
): StyleDeclaration[] {
  return reader(fields).declarations();
}

/** The answer of `matchedStyles`. */
export function readMatchedStyles(fields: readonly string[]): MatchedStyles {
  const { take, declarations, selectors, ended } = reader(fields);
  const inline = declarations();
  const rules: MatchedRule[] = [];
  while (!ended()) {
    const origin = take() as MatchedRule['origin'];
    const number = take();
    const index = take();
    rules.push({
      origin,
      sheet: number === ''
        ? undefined
        : { number: Number(number), index: Number(index) },
      selectors: selectors(),
      declarations: declarations(),
    });
  }
  return { inline, rules };
}
