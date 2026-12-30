// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The CSS domain: computed values, the inline style and the matched rules of an
// element, and the edits of inline styles and of the sheets a session creates.
//
// Every value is the engine's, which has the card's CSS as written. So an edit
// is Lynx CSS the engine parses, and the text of an inline style is the one the
// card or an edit gave it. The engine keeps no text of a sheet. So the text of
// the card's sheets is not known, and a rule of one has no `styleSheetId` and
// cannot be edited.
//
// Every method is one call to the engine's Worker
// (`ts/shared/inspector-calls.ts`), an edit with the style it is answered with
// and all edits of one `CSS.setStyleTexts` too, so what it answers is of one
// moment. The Worker has the texts of the sheets.
//
// `CSS.setStyleTexts` answers the edited rule of such a sheet by its index among
// the sheet's style rules, which is, as in web-core, the number of `{` before the
// edit less one. That is right for a sheet of top-level style rules.
//
// The engine's sheet numbers are of one card. After a reset the card is
// another, so the sheets are forgotten and not removed.

import { splitRecord } from '@lynx-js/web-core-wasm-builtins/record';
import {
  checkObject,
  checkString,
  fail,
  invalid,
  NO_NODE,
} from '../shared/cdp-params.js';
import type {
  EditedStyle,
  InspectedStyles,
  StyleEdit,
} from '../shared/inspector-calls.js';
import {
  type MatchedRule,
  readDeclarations,
  readMatchedStyles,
  type StyleDeclaration,
} from '../shared/matched-styles.js';
import { ask } from './ask.js';
import { type DomDomain, NO_CARD } from './dom.js';
import type {
  CDPParams,
  CDPResult,
  CSSProperty,
  CSSStyle,
  EmptyResult,
  RuleMatch,
  StyleSheetOrigin,
} from './types.js';

function propertyOf(
  { name, value, important }: StyleDeclaration,
): CSSProperty & { text: string } {
  const priority = important ? ' !important' : '';
  return { name, value, important, text: `${name}: ${value}${priority};` };
}

function originOf(
  origin: MatchedRule['origin'],
  created: string | undefined,
): StyleSheetOrigin {
  if (created !== undefined) return 'inspector';
  return origin === 'user-agent' ? 'user-agent' : 'regular';
}

/** The style of a rule; `sheet` is the id of the session's sheet it is of. */
function ruleStyle(
  sheet: string | undefined,
  declarations: StyleDeclaration[],
): CSSStyle {
  const cssProperties = declarations.map(propertyOf);
  return {
    ...(sheet === undefined ? {} : { styleSheetId: sheet }),
    cssProperties,
    shorthandEntries: [],
    cssText: cssProperties.map(({ text }) => text).join(' '),
  };
}

/** A matched rule as CDP's; `created` is the id of the session's sheet it is of. */
function ruleMatch(
  { origin, selectors, declarations }: MatchedRule,
  created: string | undefined,
): RuleMatch {
  return {
    rule: {
      ...(created === undefined ? {} : { styleSheetId: created }),
      origin: originOf(origin, created),
      selectorList: {
        selectors: selectors.map(({ text }) => ({ text })),
        text: selectors.map(({ text }) => text).join(', '),
      },
      style: ruleStyle(created, declarations),
    },
    matchingSelectors: selectors.flatMap(({ matches }, index) =>
      matches ? [index] : []
    ),
  };
}

export class CssDomain {
  readonly #dom: DomDomain;
  /** The engine's number of each sheet of the session, by its id. */
  readonly #sheets = new Map<string, number>();
  #created = 0;
  #disposed = false;

  constructor(dom: DomDomain) {
    this.#dom = dom;
  }

  enable(): EmptyResult {
    return {};
  }

  disable(): EmptyResult {
    return {};
  }

  async getComputedStyleForNode(
    { nodeId }: CDPParams<'CSS.getComputedStyleForNode'>,
  ): Promise<CDPResult<'CSS.getComputedStyleForNode'>> {
    const node = this.#dom.element({ nodeId });
    const record = await ask(this.#dom.card(), 'computedStyle', node)
      ?? fail(NO_NODE);
    const fields = splitRecord(record);
    const computedStyle = [];
    for (let at = 0; at < fields.length; at += 2) {
      computedStyle.push({ name: fields[at]!, value: fields[at + 1]! });
    }
    return { computedStyle };
  }

  async getMatchedStylesForNode(
    { nodeId }: CDPParams<'CSS.getMatchedStylesForNode'>,
  ): Promise<CDPResult<'CSS.getMatchedStylesForNode'>> {
    const node = this.#dom.element({ nodeId });
    const styles = await ask(this.#dom.card(), 'styles', node) ?? fail(NO_NODE);
    const created = new Map(
      Array.from(this.#sheets, ([id, number]) => [number, id]),
    );
    const rules = styles.matched === undefined
      ? []
      : readMatchedStyles(styles.matched).rules;
    return {
      inlineStyle: this.#inlineStyle(node, styles),
      matchedCSSRules: rules.map((rule) =>
        ruleMatch(rule, rule.sheet && created.get(rule.sheet.number))
      ),
    };
  }

  async createStyleSheet(): Promise<CDPResult<'CSS.createStyleSheet'>> {
    const card = this.#dom.card();
    const number = await ask(card, 'createSheet') ?? fail(NO_CARD);
    if (this.#disposed) void ask(card, 'removeSheets', [number]);
    this.#created += 1;
    const styleSheetId = `inspector-stylesheet-${String(this.#created)}`;
    this.#sheets.set(styleSheetId, number);
    return { styleSheetId };
  }

  async setStyleSheetText(
    { styleSheetId, text }: CDPParams<'CSS.setStyleSheetText'>,
  ): Promise<CDPResult<'CSS.setStyleSheetText'>> {
    checkString(text, 'text');
    const sheet = this.#sheet(styleSheetId);
    await ask(this.#dom.card(), 'setSheetText', sheet, text);
    return {};
  }

  async setStyleTexts(
    { edits }: CDPParams<'CSS.setStyleTexts'>,
  ): Promise<CDPResult<'CSS.setStyleTexts'>> {
    if (!Array.isArray(edits)) {
      invalid('Invalid parameters: edits must be an array');
    }
    const planned = edits.map((edit): StyleEdit => {
      checkObject(edit, 'an edit');
      const { styleSheetId, range, text } = edit;
      checkString(styleSheetId, 'styleSheetId');
      checkString(text, 'text');
      return { target: this.#target(styleSheetId), range, text };
    });
    const edited = await ask(this.#dom.card(), 'editStyles', planned)
      ?? fail(NO_CARD);
    return {
      styles: edited.map((state, at) =>
        this.#editedStyle(state, planned[at]!, edits[at]!.styleSheetId)
      ),
    };
  }

  /** The card is gone, and its sheets with it. */
  forget(): void {
    this.#sheets.clear();
  }

  dispose(): void {
    this.#disposed = true;
    const sheets = [...this.#sheets.values()];
    this.forget();
    if (sheets.length !== 0) {
      void ask(this.#dom.view.inspectedCard, 'removeSheets', sheets);
    }
  }

  #sheet(id: string): number {
    return this.#sheets.get(id) ?? fail('No style sheet with given id found');
  }

  /** What an edit of `styleSheetId` changes. */
  #target(styleSheetId: string): StyleEdit['target'] {
    const inline = /^inline:(\d+)$/.exec(styleSheetId);
    return inline === null
      ? { sheet: this.#sheet(styleSheetId) }
      : { node: this.#dom.element({ nodeId: Number(inline[1]) }) };
  }

  #editedStyle(
    { element, rule }: EditedStyle,
    { target }: StyleEdit,
    styleSheetId: string,
  ): CSSStyle {
    return 'node' in target
      ? this.#inlineStyle(target.node, element!)
      : ruleStyle(
        styleSheetId,
        rule === undefined ? [] : readDeclarations(rule),
      );
  }

  #inlineStyle(node: number, { inline, matched }: InspectedStyles): CSSStyle {
    return {
      styleSheetId: `inline:${String(this.#dom.idOf(node))}`,
      cssProperties: matched === undefined
        ? []
        : readMatchedStyles(matched).inline.map(propertyOf),
      shorthandEntries: [],
      cssText: inline,
    };
  }
}
