// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { CDP_INSPECTOR_STYLE_ATTRIBUTE, CDPProtocolError } from './types.js';
import type * as CDP from './types.js';
import type { CDPParams, CDPResult } from './types.js';

const INLINE_STYLE_ID_RE = /^inline:(\d+)$/;

type TransformFlags = [boolean, boolean, boolean, boolean];
type SheetSource = HTMLStyleElement | CSSStyleSheet;
type NativeRule = ReturnType<CSSRuleList['item']>;

interface RuleSlot {
  rawRule: CSSStyleRule;
  selectorText: string;
  cdpRule?: CDP.CSSRule;
}

interface TrackedSheet {
  id: string;
  origin: CDP.StyleSheetOrigin;
  source: SheetSource;
  ruleSlots: Array<RuleSlot | undefined>;
  cssSheet: CSSStyleSheet | null;
  ruleCount: number;
  firstRule: NativeRule;
  textSnapshot: string | null;
}

function getCssRules(sheet: CSSStyleSheet | null): CSSRuleList | undefined {
  try {
    return sheet?.cssRules;
  } catch {
    return undefined;
  }
}

function getTransformFlags(lynxView: HTMLElement): TransformFlags {
  return (['vw', 'vh', 'rem', 'sp'] as const).map((unit) => {
    const value = lynxView.getAttribute(`transform-${unit}`);
    return value !== null && value !== 'false';
  }) as TransformFlags;
}

async function transformDeclarations(
  declText: string,
  transforms: TransformFlags,
  doc: Document,
): Promise<string> {
  if (!declText.trim()) return '';
  const { wasmInstance } = await import('../client/wasm.js');
  const scratch = doc.createElement('div');
  const ok = wasmInstance.set_inline_styles_in_str(
    scratch,
    declText,
    ...transforms,
  );
  return ok ? (scratch.getAttribute('style') ?? declText) : declText;
}

function spliceRange(
  text: string,
  range: CDP.SourceRange,
  replacement: string,
) {
  const lines = text.split('\n');
  const toOffset = (line: number, col: number) => {
    if (
      line < 0 || col < 0 || line >= lines.length || col > lines[line]!.length
    ) {
      throw new CDPProtocolError('SourceRange out of bounds', -32602);
    }
    return lines.slice(0, line).reduce((sum, l) => sum + l.length + 1, col);
  };
  const startOffset = toOffset(range.startLine, range.startColumn);
  const endOffset = toOffset(range.endLine, range.endColumn);
  if (startOffset > endOffset) {
    throw new CDPProtocolError('SourceRange start exceeds end', -32602);
  }
  return {
    text: text.slice(0, startOffset) + replacement + text.slice(endOffset),
    startOffset,
  };
}

function buildStyle(
  styleSheetId: string,
  decl: CSSStyleDeclaration | null,
  cssText: string,
): CDP.CSSStyle {
  const cssProperties: CDP.CSSProperty[] = decl
    ? Array.from(decl, (name) => {
      const value = decl.getPropertyValue(name);
      const important = decl.getPropertyPriority(name) === 'important';
      const suffix = important ? ' !important' : '';
      return { name, value, important, text: `${name}: ${value}${suffix};` };
    })
    : [];
  return { styleSheetId, cssProperties, shorthandEntries: [], cssText };
}

export class CSSDomain {
  readonly #createdInspectors = new Set<HTMLStyleElement>();
  #sheets = new Map<string, TrackedSheet>();
  #sourceToId = new WeakMap<object, string>();
  #nextSheetId = 0;

  constructor(private readonly dom: CDP.DOMNodeResolver) {}

  enable = (): CDPResult<'CSS.enable'> => ({});
  disable = (): CDPResult<'CSS.disable'> => ({});

  getComputedStyleForNode(
    params: CDPParams<'CSS.getComputedStyleForNode'>,
  ): CDPResult<'CSS.getComputedStyleForNode'> {
    const element = this.dom.resolveElement({ nodeId: params.nodeId });
    const style = (element.ownerDocument.defaultView ?? window)
      .getComputedStyle(element);
    return {
      computedStyle: Array.from(style, (name) => ({
        name,
        value: style.getPropertyValue(name),
      })),
    };
  }

  async getMatchedStylesForNode(
    params: CDPParams<'CSS.getMatchedStylesForNode'>,
  ): Promise<CDPResult<'CSS.getMatchedStylesForNode'>> {
    const element = this.dom.resolveElement({ nodeId: params.nodeId });
    this.#syncSheets();
    const matchedCSSRules: CDP.RuleMatch[] = [];
    for (const sheet of this.#sheets.values()) {
      for (const slot of sheet.ruleSlots) {
        if (!slot) continue;
        try {
          if (element.matches(slot.selectorText)) {
            matchedCSSRules.push({
              rule: this.#materializeRule(sheet, slot),
              matchingSelectors: [0],
            });
          }
        } catch {
          // Ignore selectors unsupported by Element.matches.
        }
      }
    }
    return { inlineStyle: this.#buildInlineStyle(element), matchedCSSRules };
  }

  createStyleSheet(
    _params?: CDPParams<'CSS.createStyleSheet'>,
  ): CDPResult<'CSS.createStyleSheet'> {
    const shadowRoot = this.dom.lynxView.shadowRoot;
    if (!shadowRoot) {
      throw new CDPProtocolError('ShadowRoot unavailable', -32000);
    }
    const styleEl = this.dom.lynxView.ownerDocument.createElement('style');
    styleEl.setAttribute(CDP_INSPECTOR_STYLE_ATTRIBUTE, 'inspector');
    shadowRoot.appendChild(styleEl);
    this.#createdInspectors.add(styleEl);
    const sheet = this.#upsertSheet(styleEl, 'inspector');
    this.#sheets.set(sheet.id, sheet);
    return { styleSheetId: sheet.id };
  }

  async setStyleSheetText(
    params: CDPParams<'CSS.setStyleSheetText'>,
  ): Promise<CDPResult<'CSS.setStyleSheetText'>> {
    this.#syncSheets();
    const sheet = this.#getEditableSheet(params.styleSheetId);
    const lynxView = this.dom.lynxView;
    const mod = await import('../client/mainthread/TemplateManager.js');
    const entryName = 'nodeType' in sheet.source
      ? (sheet.source.getAttribute('name') ?? undefined)
      : undefined;
    const decoded = await mod.templateManager.decodeMarkupStyles(
      [params.text],
      true,
      getTransformFlags(lynxView),
      entryName,
    );
    this.#applySheetText(sheet, decoded.styleContent);
    return {};
  }

  async setStyleTexts(
    params: CDPParams<'CSS.setStyleTexts'>,
  ): Promise<CDPResult<'CSS.setStyleTexts'>> {
    this.#syncSheets();
    const lynxView = this.dom.lynxView;
    const transforms = getTransformFlags(lynxView);
    const simulatedTexts = new Map<string, string>();
    const plan: Array<
      [CDP.StyleDeclarationEdit, string, number, Element | TrackedSheet]
    > = [];

    for (const edit of params.edits) {
      const inlineMatch = INLINE_STYLE_ID_RE.exec(edit.styleSheetId);
      const target = inlineMatch
        ? this.dom.resolveElement({ nodeId: Number(inlineMatch[1]) })
        : this.#getEditableSheet(edit.styleSheetId);
      const transformed = await transformDeclarations(
        edit.text,
        transforms,
        lynxView.ownerDocument,
      );
      const baseText = 'nodeType' in target
        ? (target.getAttribute('style') ?? '')
        : this.#getSheetText(target);
      const currentText = simulatedTexts.get(edit.styleSheetId) ?? baseText;
      const spliced = spliceRange(currentText, edit.range, transformed);
      const ruleIndex = Math.max(
        0,
        currentText.slice(0, spliced.startOffset).split('{').length - 2,
      );
      simulatedTexts.set(edit.styleSheetId, spliced.text);
      plan.push([edit, spliced.text, ruleIndex, target]);
    }

    const styles = plan.map(([edit, nextText, ruleIndex, target]) => {
      if ('nodeType' in target) {
        if (nextText.trim()) target.setAttribute('style', nextText);
        else target.removeAttribute('style');
        return this.#buildInlineStyle(target);
      }
      const updated = this.#applySheetText(target, nextText);
      const slot = updated.ruleSlots[ruleIndex];
      return slot
        ? this.#materializeRule(updated, slot).style
        : buildStyle(edit.styleSheetId, null, '');
    });
    return { styles };
  }

  onDocumentUpdated(): void {
    this.#sheets.clear();
    this.#sourceToId = new WeakMap();
  }

  dispose(): void {
    for (const styleEl of this.#createdInspectors) styleEl.remove();
    this.#createdInspectors.clear();
    this.onDocumentUpdated();
  }

  #getEditableSheet(styleSheetId: string): TrackedSheet {
    const sheet = this.#sheets.get(styleSheetId);
    if (!sheet) {
      throw new CDPProtocolError('No style sheet with given id found', -32000);
    }
    return sheet;
  }

  #getSheetText(sheet: TrackedSheet): string {
    if ('nodeType' in sheet.source) return sheet.source.textContent ?? '';
    return Array.from(getCssRules(sheet.source) ?? [], (r) => r.cssText)
      .join('\n');
  }

  #applySheetText(sheet: TrackedSheet, cssText: string): TrackedSheet {
    if ('replaceSync' in sheet.source) sheet.source.replaceSync(cssText);
    else sheet.source.textContent = cssText;
    const updated = this.#upsertSheet(sheet.source, sheet.origin, true);
    this.#sheets.set(updated.id, updated);
    return updated;
  }

  #buildInlineStyle(element: Element): CDP.CSSStyle {
    const cssText = element.getAttribute('style') ?? '';
    const styleSheetId = `inline:${this.dom.getNodeId(element)}`;
    return buildStyle(styleSheetId, (element as HTMLElement).style, cssText);
  }

  #materializeRule(sheet: TrackedSheet, slot: RuleSlot): CDP.CSSRule {
    if (!slot.cdpRule) {
      const decl = slot.rawRule.style;
      slot.cdpRule = {
        styleSheetId: sheet.id,
        origin: sheet.origin,
        selectorList: {
          selectors: [{ text: slot.selectorText }],
          text: slot.selectorText,
        },
        style: buildStyle(sheet.id, decl, decl.cssText),
      };
    }
    return slot.cdpRule;
  }

  #upsertSheet(
    source: SheetSource,
    origin: CDP.StyleSheetOrigin,
    forceReindex = false,
  ): TrackedSheet {
    const id = this.#sourceToId.get(source)
      ?? `${origin}-stylesheet-${++this.#nextSheetId}`;
    const existing = this.#sheets.get(id);
    const cssSheet = 'sheet' in source ? source.sheet : source;
    const cssRules = getCssRules(cssSheet);
    const ruleCount = cssRules?.length ?? 0;
    const firstRule = cssRules?.[0] ?? null;
    const textSnapshot = 'nodeType' in source
      ? (source.textContent ?? '')
      : null;
    if (
      !forceReindex
      && existing
      && existing.cssSheet === cssSheet
      && existing.ruleCount === ruleCount
      && existing.firstRule === firstRule
      && existing.textSnapshot === textSnapshot
    ) {
      return existing;
    }
    const ruleSlots = Array.from(cssRules ?? [], (rule) => {
      if (rule.type !== 1) return undefined;
      const styleRule = rule as CSSStyleRule;
      return { rawRule: styleRule, selectorText: styleRule.selectorText };
    });
    const sheet: TrackedSheet = {
      id,
      origin,
      source,
      ruleSlots,
      cssSheet,
      ruleCount,
      firstRule,
      textSnapshot,
    };
    this.#sourceToId.set(source, id);
    return sheet;
  }

  #syncSheets(): void {
    const shadowRoot = this.dom.lynxView.shadowRoot;
    if (!shadowRoot) {
      this.#sheets.clear();
      return;
    }
    const nextSheets = new Map<string, TrackedSheet>();
    for (let i = 0; i < shadowRoot.children.length; i++) {
      const el = shadowRoot.children[i]!;
      const attr = el.getAttribute(CDP_INSPECTOR_STYLE_ATTRIBUTE);
      if (el.localName !== 'style' || attr === 'true') continue;
      const origin: CDP.StyleSheetOrigin = attr === 'inspector'
        ? 'inspector'
        : 'regular';
      const sheet = this.#upsertSheet(el as HTMLStyleElement, origin);
      nextSheets.set(sheet.id, sheet);
    }
    for (const adopted of shadowRoot.adoptedStyleSheets ?? []) {
      const sheet = this.#upsertSheet(adopted, 'regular');
      nextSheets.set(sheet.id, sheet);
    }
    this.#sheets = nextSheets;
  }
}
