// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { CDP_INSPECTOR_STYLE_ATTRIBUTE, CDPProtocolError } from './types.js';
import type * as CDP from './types.js';
import type { CDPParams, CDPResult } from './types.js';

const INLINE_STYLE_ID_RE = /^inline:(\d+)$/;

type TransformFlags = [boolean, boolean, boolean, boolean];
type SheetSource = HTMLStyleElement | CSSStyleSheet;

interface LynxViewWithTransforms extends HTMLElement {
  transformVW?: boolean;
  transformVH?: boolean;
  transformREM?: boolean;
  transformSP?: boolean;
}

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
  firstRule: CSSRule | null;
  textSnapshot: string | null;
}

interface PlannedEdit {
  edit: CDP.StyleDeclarationEdit;
  nextText: string;
  ruleIndex: number;
  target: Element | TrackedSheet;
}

function getTransformFlags(lynxView: HTMLElement): TransformFlags {
  const view = lynxView as LynxViewWithTransforms;
  return [
    Boolean(view.transformVW),
    Boolean(view.transformVH),
    Boolean(view.transformREM),
    Boolean(view.transformSP),
  ];
}

async function transformDeclarations(
  declarationText: string,
  transforms: TransformFlags,
): Promise<string> {
  if (!declarationText.trim()) return '';
  const { wasmInstance } = await import('../client/wasm.js');
  const scratch = document.createElement('div');
  const changed = wasmInstance.set_inline_styles_in_str(
    scratch,
    declarationText,
    ...transforms,
  );
  return changed
    ? (scratch.getAttribute('style') ?? declarationText)
    : declarationText;
}

function spliceRange(
  text: string,
  range: CDP.SourceRange,
  replacement: string,
): { text: string; startOffset: number } {
  const lines = text.split('\n');
  const toOffset = (line: number, column: number): number => {
    if (
      line < 0
      || column < 0
      || line >= lines.length
      || column > lines[line]!.length
    ) {
      throw new CDPProtocolError('SourceRange out of bounds', -32602);
    }
    return lines.slice(0, line).reduce(
      (sum, row) => sum + row.length + 1,
      column,
    );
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
  declaration: CSSStyleDeclaration | null,
  cssText: string,
): CDP.CSSStyle {
  const cssProperties: CDP.CSSProperty[] = declaration
    ? Array.from(declaration, (name) => {
      const value = declaration.getPropertyValue(name);
      const important = declaration.getPropertyPriority(name) === 'important';
      const prioritySuffix = important ? ' !important' : '';
      return {
        name,
        value,
        important,
        text: `${name}: ${value}${prioritySuffix};`,
      };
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

  enable(): CDPResult<'CSS.enable'> {
    return {};
  }

  disable(): CDPResult<'CSS.disable'> {
    return {};
  }

  getComputedStyleForNode(
    params: CDPParams<'CSS.getComputedStyleForNode'>,
  ): CDPResult<'CSS.getComputedStyleForNode'> {
    const element = this.dom.resolveElement({ nodeId: params.nodeId });
    const style = getComputedStyle(element);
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
          // Ignore selectors unsupported by Element.matches (e.g. ::part).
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
    const styleElement = document.createElement('style');
    styleElement.setAttribute(CDP_INSPECTOR_STYLE_ATTRIBUTE, 'inspector');
    shadowRoot.appendChild(styleElement);
    this.#createdInspectors.add(styleElement);
    const sheet = this.#upsertSheet(styleElement, 'inspector');
    this.#sheets.set(sheet.id, sheet);
    return { styleSheetId: sheet.id };
  }

  async setStyleSheetText(
    params: CDPParams<'CSS.setStyleSheetText'>,
  ): Promise<CDPResult<'CSS.setStyleSheetText'>> {
    this.#syncSheets();
    const sheet = this.#getEditableSheet(params.styleSheetId);
    const { templateManager } = await import(
      '../client/mainthread/TemplateManager.js'
    );
    const entryName = sheet.source instanceof HTMLStyleElement
      ? (sheet.source.getAttribute('name') ?? undefined)
      : undefined;
    const decoded = await templateManager.decodeMarkupStyles(
      [params.text],
      true,
      getTransformFlags(this.dom.lynxView),
      entryName,
    );
    this.#applySheetText(sheet, decoded.styleContent);
    return {};
  }

  async setStyleTexts(
    params: CDPParams<'CSS.setStyleTexts'>,
  ): Promise<CDPResult<'CSS.setStyleTexts'>> {
    this.#syncSheets();
    const transforms = getTransformFlags(this.dom.lynxView);
    const simulatedTexts = new Map<string, string>();
    const plannedEdits: PlannedEdit[] = [];

    for (const edit of params.edits) {
      const inlineMatch = INLINE_STYLE_ID_RE.exec(edit.styleSheetId);
      const target = inlineMatch
        ? this.dom.resolveElement({ nodeId: Number(inlineMatch[1]) })
        : this.#getEditableSheet(edit.styleSheetId);
      const transformed = await transformDeclarations(edit.text, transforms);
      const baseText = target instanceof Element
        ? (target.getAttribute('style') ?? '')
        : this.#getSheetText(target);
      const currentText = simulatedTexts.get(edit.styleSheetId) ?? baseText;
      const spliced = spliceRange(currentText, edit.range, transformed);
      const ruleIndex = Math.max(
        0,
        currentText.slice(0, spliced.startOffset).split('{').length - 2,
      );
      simulatedTexts.set(edit.styleSheetId, spliced.text);
      plannedEdits.push({
        edit,
        nextText: spliced.text,
        ruleIndex,
        target,
      });
    }

    const styles = plannedEdits.map(({ edit, nextText, ruleIndex, target }) => {
      if (target instanceof Element) {
        if (nextText.trim()) {
          target.setAttribute('style', nextText);
        } else {
          target.removeAttribute('style');
        }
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
    for (const styleElement of this.#createdInspectors) {
      if (!styleElement.isConnected) {
        this.#createdInspectors.delete(styleElement);
      }
    }
    this.#sheets.clear();
    this.#sourceToId = new WeakMap();
  }

  dispose(): void {
    for (const styleElement of this.#createdInspectors) {
      styleElement.remove();
    }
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
    if (sheet.source instanceof HTMLStyleElement) {
      return sheet.source.textContent ?? '';
    }
    return Array.from(sheet.source.cssRules, (rule) => rule.cssText).join('\n');
  }

  #applySheetText(sheet: TrackedSheet, cssText: string): TrackedSheet {
    if (sheet.source instanceof HTMLStyleElement) {
      sheet.source.textContent = cssText;
    } else {
      sheet.source.replaceSync(cssText);
    }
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
      const declaration = slot.rawRule.style;
      slot.cdpRule = {
        styleSheetId: sheet.id,
        origin: sheet.origin,
        selectorList: {
          selectors: [{ text: slot.selectorText }],
          text: slot.selectorText,
        },
        style: buildStyle(sheet.id, declaration, declaration.cssText),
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
    const isStyleElement = source instanceof HTMLStyleElement;
    const cssSheet = isStyleElement ? source.sheet : source;
    const cssRules = cssSheet?.cssRules;
    const ruleCount = cssRules?.length ?? 0;
    const firstRule = cssRules?.[0] ?? null;
    const textSnapshot = isStyleElement ? (source.textContent ?? '') : null;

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
      if (rule.type !== CSSRule.STYLE_RULE) return undefined;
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
    for (const element of shadowRoot.children) {
      if (element.localName !== 'style') continue;
      const origin: CDP.StyleSheetOrigin =
        element.hasAttribute(CDP_INSPECTOR_STYLE_ATTRIBUTE)
          ? 'inspector'
          : 'regular';
      const sheet = this.#upsertSheet(element as HTMLStyleElement, origin);
      nextSheets.set(sheet.id, sheet);
    }
    for (const adopted of shadowRoot.adoptedStyleSheets) {
      const sheet = this.#upsertSheet(adopted, 'regular');
      nextSheets.set(sheet.id, sheet);
    }
    this.#sheets = nextSheets;
  }
}
