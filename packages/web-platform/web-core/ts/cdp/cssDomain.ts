// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  CDP_INSPECTOR_STYLE_ATTRIBUTE,
  CDP_OVERLAY_ATTRIBUTE,
  CDPProtocolError,
} from './types.js';
import type * as CDP from './types.js';
import type { CDPParams, CDPResult } from './types.js';

const CDP_FONTFACE_STYLE_ATTRIBUTE = 'data-lynx-cdp-fontface';
const INLINE_STYLE_ID_RE = /^inline:(\d+)$/;

type TransformFlags = [boolean, boolean, boolean, boolean];
type SheetSource = HTMLStyleElement | HTMLLinkElement | CSSStyleSheet;

interface RuleSlot {
  rawRule: CSSStyleRule;
  selectorText: string;
  cdpRule?: CDP.CSSRule;
}

interface TrackedSheet {
  id: string;
  origin: CDP.StyleSheetOrigin;
  source: SheetSource;
  fontFaceElement?: HTMLStyleElement;
  ruleSlots: Array<RuleSlot | undefined>;
  indexedSheet: CSSStyleSheet | null;
  indexedText: string | null;
  indexedRuleCount: number;
  indexedFirstRule: CSSRule | null;
}

interface PlannedEdit {
  edit: CDP.StyleDeclarationEdit;
  nextText: string;
  ruleIndex: number;
  target: Element | TrackedSheet;
}

function getTransformFlags(lynxView: HTMLElement): TransformFlags {
  return (['vw', 'vh', 'rem', 'sp'] as const).map((unit) => {
    const value = lynxView.getAttribute(`transform-${unit}`);
    return value !== null && value !== 'false';
  }) as TransformFlags;
}

function getCssRules(sheet: CSSStyleSheet | null): CSSRuleList | undefined {
  try {
    return sheet?.cssRules;
  } catch {
    return undefined;
  }
}

function isTrackedStyleNode(node: Node | null): node is Element {
  if (node?.nodeType !== 1) return false;
  const el = node as Element;
  if (el.localName !== 'style' && el.localName !== 'link') return false;
  return (
    el.getAttribute(CDP_INSPECTOR_STYLE_ATTRIBUTE) !== 'true'
    && !el.hasAttribute(CDP_FONTFACE_STYLE_ATTRIBUTE)
    && !el.hasAttribute(CDP_OVERLAY_ATTRIBUTE)
    && !el.closest(`[${CDP_OVERLAY_ATTRIBUTE}]`)
  );
}

function touchesStyleNode(node: Node): boolean {
  if (isTrackedStyleNode(node)) return true;
  if (node.nodeType !== 1) return false;
  const el = node as Element;
  if (el.hasAttribute(CDP_OVERLAY_ATTRIBUTE)) return false;
  return Array.from(el.querySelectorAll('style,link')).some(isTrackedStyleNode);
}

async function transformDeclarations(
  declText: string,
  transforms: TransformFlags,
  doc: Document,
): Promise<string> {
  if (!declText.trim()) return '';
  const { wasmInstance } = await import('../client/wasm.js');
  const scratch = doc.createElement('div');
  const changed = wasmInstance.set_inline_styles_in_str(
    scratch,
    declText,
    ...transforms,
  );
  return changed ? (scratch.getAttribute('style') ?? declText) : declText;
}

function spliceRange(
  text: string,
  range: CDP.SourceRange,
  replacement: string,
): { text: string; startOffset: number } {
  if (!range || typeof range !== 'object') {
    throw new CDPProtocolError('Invalid SourceRange', -32602);
  }
  const lines = text.split('\n');
  const toOffset = (line: number, column: number): number => {
    if (
      !Number.isInteger(line) || !Number.isInteger(column)
      || line < 0 || column < 0
      || line >= lines.length || column > lines[line]!.length
    ) {
      throw new CDPProtocolError('SourceRange out of bounds', -32602);
    }
    return lines.slice(0, line).reduce((sum, l) => sum + l.length + 1, column);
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
      return {
        name,
        value,
        important,
        text: `${name}: ${value}${important ? ' !important' : ''};`,
        parsedOk: true,
        disabled: false,
      };
    })
    : [];
  return { styleSheetId, cssProperties, shorthandEntries: [], cssText };
}

export class CSSDomain {
  readonly #createdInspectors = new Set<HTMLStyleElement>();
  #sheets = new Map<string, TrackedSheet>();
  #sourceToId = new WeakMap<object, string>();
  #adoptedSheets: readonly CSSStyleSheet[] = [];
  #nextSheetId = 0;
  #dirty = true;
  #observedRoot: Node | null = null;
  #observer: MutationObserver | null = null;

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
    const element = this.dom.resolveElement({ nodeId: params?.nodeId });
    const win = element.ownerDocument.defaultView ?? window;
    const style = win.getComputedStyle(element);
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
    const element = this.dom.resolveElement({ nodeId: params?.nodeId });
    this.#ensureSynced();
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
    this.#ensureSynced();
    const lynxView = this.dom.lynxView;
    const styleElement = lynxView.ownerDocument.createElement('style');
    styleElement.setAttribute(CDP_INSPECTOR_STYLE_ATTRIBUTE, 'inspector');
    (lynxView.shadowRoot ?? lynxView).appendChild(styleElement);
    this.#createdInspectors.add(styleElement);
    const id = `inspector-stylesheet-${++this.#nextSheetId}`;
    const sheet: TrackedSheet = {
      id,
      origin: 'inspector',
      source: styleElement,
      ruleSlots: [],
      indexedSheet: styleElement.sheet,
      indexedText: '',
      indexedRuleCount: 0,
      indexedFirstRule: null,
    };
    this.#sheets.set(id, sheet);
    this.#sourceToId.set(styleElement, id);
    this.#observer?.takeRecords();
    return { styleSheetId: id };
  }

  async setStyleSheetText(
    params: CDPParams<'CSS.setStyleSheetText'>,
  ): Promise<CDPResult<'CSS.setStyleSheetText'>> {
    if (
      typeof params?.styleSheetId !== 'string'
      || typeof params?.text !== 'string'
    ) {
      throw new CDPProtocolError('Invalid styleSheetId or text', -32602);
    }
    this.#ensureSynced();
    const sheet = this.#getEditableSheet(params.styleSheetId);
    const lynxView = this.dom.lynxView;
    const { templateManager } = await import(
      '../client/mainthread/TemplateManager.js'
    );
    const entryName = 'nodeType' in sheet.source
      ? (sheet.source.getAttribute('name') ?? undefined)
      : undefined;
    const decoded = await templateManager.decodeMarkupStyles(
      [params.text],
      true,
      getTransformFlags(lynxView),
      entryName,
    );
    this.#applySheetText(sheet, decoded.styleContent);
    if (decoded.fontFaceContent.trim()) {
      if (!sheet.fontFaceElement) {
        const fontFaceEl = lynxView.ownerDocument.createElement('style');
        fontFaceEl.setAttribute(CDP_FONTFACE_STYLE_ATTRIBUTE, sheet.id);
        lynxView.appendChild(fontFaceEl);
        sheet.fontFaceElement = fontFaceEl;
      }
      sheet.fontFaceElement.textContent = decoded.fontFaceContent;
    } else if (sheet.fontFaceElement) {
      sheet.fontFaceElement.remove();
      sheet.fontFaceElement = undefined;
    }
    return {};
  }

  async setStyleTexts(
    params: CDPParams<'CSS.setStyleTexts'>,
  ): Promise<CDPResult<'CSS.setStyleTexts'>> {
    if (!Array.isArray(params?.edits)) {
      throw new CDPProtocolError('edits must be an array', -32602);
    }
    this.#ensureSynced();
    const lynxView = this.dom.lynxView;
    const transforms = getTransformFlags(lynxView);
    const simulatedTexts = new Map<string, string>();
    const plannedEdits: PlannedEdit[] = [];

    for (const edit of params.edits) {
      if (
        typeof edit?.styleSheetId !== 'string'
        || typeof edit?.text !== 'string'
        || !edit?.range
      ) {
        throw new CDPProtocolError('Invalid style declaration edit', -32602);
      }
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
      const { text: nextText, startOffset } = spliceRange(
        currentText,
        edit.range,
        transformed,
      );
      const ruleIndex = Math.max(
        0,
        currentText.slice(0, startOffset).split('{').length - 2,
      );
      simulatedTexts.set(edit.styleSheetId, nextText);
      plannedEdits.push({ edit, nextText, ruleIndex, target });
    }

    const styles = plannedEdits.map(({ edit, nextText, ruleIndex, target }) => {
      if ('nodeType' in target) {
        if (nextText.trim()) target.setAttribute('style', nextText);
        else target.removeAttribute('style');
        return this.#buildInlineStyle(target);
      }
      this.#applySheetText(target, nextText);
      const slot = target.ruleSlots[ruleIndex];
      return slot
        ? this.#materializeRule(target, slot).style
        : buildStyle(edit.styleSheetId, null, '');
    });
    return { styles };
  }

  onDocumentUpdated(): void {
    this.#observer?.disconnect();
    this.#observer = null;
    this.#observedRoot = null;
    this.#adoptedSheets = [];
    this.#dirty = true;
    for (const sheet of this.#sheets.values()) {
      sheet.fontFaceElement?.remove();
    }
    const selector = `:scope > style[${CDP_FONTFACE_STYLE_ATTRIBUTE}]`;
    for (const el of this.dom.lynxView.querySelectorAll(selector)) {
      el.remove();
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
    if (sheet.origin === 'user-agent') {
      throw new CDPProtocolError('Style sheet cannot be edited', -32000);
    }
    return sheet;
  }

  #getSheetText(sheet: TrackedSheet): string {
    if ('nodeType' in sheet.source) return sheet.source.textContent ?? '';
    return Array.from(getCssRules(sheet.source) ?? [], (r) => r.cssText).join(
      '\n',
    );
  }

  #applySheetText(sheet: TrackedSheet, cssText: string): void {
    this.#flushPendingMutations();
    if ('replaceSync' in sheet.source) {
      sheet.source.replaceSync(cssText);
      this.#indexSheet(sheet);
    } else {
      (sheet.source as HTMLStyleElement).textContent = cssText;
      this.#indexSheet(sheet);
      this.#observer?.takeRecords();
    }
  }

  #buildInlineStyle(element: Element): CDP.CSSStyle {
    const cssText = element.getAttribute('style') ?? '';
    const styleSheetId = `inline:${this.dom.getNodeId(element)}`;
    return buildStyle(styleSheetId, (element as HTMLElement).style, cssText);
  }

  #materializeRule(sheet: TrackedSheet, slot: RuleSlot): CDP.CSSRule {
    return (slot.cdpRule ??= {
      styleSheetId: sheet.id,
      origin: sheet.origin,
      selectorList: {
        selectors: [{ text: slot.selectorText }],
        text: slot.selectorText,
      },
      style: buildStyle(
        sheet.id,
        slot.rawRule.style,
        slot.rawRule.style.cssText,
      ),
    });
  }

  #indexSheet(sheet: TrackedSheet): void {
    const cssSheet = 'sheet' in sheet.source
      ? sheet.source.sheet
      : sheet.source;
    const cssRules = getCssRules(cssSheet);
    sheet.ruleSlots = Array.from(cssRules ?? [], (rule) =>
      rule.type === 1
        ? {
          rawRule: rule as CSSStyleRule,
          selectorText: (rule as CSSStyleRule).selectorText,
        }
        : undefined);
    sheet.indexedSheet = cssSheet;
    sheet.indexedRuleCount = cssRules?.length ?? 0;
    sheet.indexedFirstRule = cssRules?.[0] ?? null;
    sheet.indexedText =
      'nodeType' in sheet.source && sheet.source.localName === 'style'
        ? (sheet.source.textContent ?? '')
        : null;
  }

  #isSheetCurrent(sheet: TrackedSheet): boolean {
    const cssSheet = 'sheet' in sheet.source
      ? sheet.source.sheet
      : sheet.source;
    if (sheet.indexedSheet !== cssSheet) return false;
    const cssRules = getCssRules(cssSheet);
    if (sheet.indexedRuleCount !== (cssRules?.length ?? 0)) return false;
    if (sheet.indexedFirstRule !== (cssRules?.[0] ?? null)) return false;
    return !('nodeType' in sheet.source && sheet.source.localName === 'style')
      || sheet.indexedText === (sheet.source.textContent ?? '');
  }

  #handleMutations(records: MutationRecord[]): void {
    if (this.#dirty) return;
    for (const record of records) {
      if (
        isTrackedStyleNode(record.target)
        || (record.type === 'characterData'
          && isTrackedStyleNode(record.target.parentNode))
        || (record.type === 'childList'
          && ([...record.addedNodes].some(touchesStyleNode)
            || [...record.removedNodes].some(touchesStyleNode)))
      ) {
        this.#dirty = true;
        return;
      }
    }
  }

  #flushPendingMutations(): void {
    const pending = this.#observer?.takeRecords();
    if (pending?.length) this.#handleMutations(pending);
  }

  #ensureSynced(): void {
    const shadowRoot = this.dom.lynxView.shadowRoot;
    const root = shadowRoot ?? this.dom.lynxView;
    if (root !== this.#observedRoot) {
      this.#observer?.disconnect();
      this.#observer = new MutationObserver((r) => this.#handleMutations(r));
      this.#observer.observe(root, {
        childList: true,
        characterData: true,
        attributes: true,
        subtree: true,
      });
      this.#observedRoot = root;
      this.#dirty = true;
    } else {
      this.#flushPendingMutations();
    }

    const adopted = shadowRoot?.adoptedStyleSheets ?? [];
    if (
      !this.#dirty
      && (adopted.length !== this.#adoptedSheets.length
        || adopted.some((s, i) => s !== this.#adoptedSheets[i])
        || [...this.#sheets.values()].some((s) => !this.#isSheetCurrent(s)))
    ) {
      this.#dirty = true;
    }
    if (!this.#dirty) return;

    const nextSheets = new Map<string, TrackedSheet>();
    const registerSheet = (
      source: SheetSource,
      origin: CDP.StyleSheetOrigin,
    ) => {
      const id = this.#sourceToId.get(source)
        ?? `${origin}-stylesheet-${++this.#nextSheetId}`;
      const existing = this.#sheets.get(id);
      if (existing && this.#isSheetCurrent(existing)) {
        nextSheets.set(id, existing);
        return;
      }
      const sheet: TrackedSheet = existing ?? {
        id,
        origin,
        source,
        ruleSlots: [],
        indexedSheet: null,
        indexedText: null,
        indexedRuleCount: -1,
        indexedFirstRule: null,
      };
      this.#sourceToId.set(source, id);
      this.#indexSheet(sheet);
      nextSheets.set(id, sheet);
    };

    for (const node of root.querySelectorAll('style,link[rel="stylesheet"]')) {
      if (!isTrackedStyleNode(node)) continue;
      if (node.localName === 'style') {
        const origin: CDP.StyleSheetOrigin =
          node.getAttribute(CDP_INSPECTOR_STYLE_ATTRIBUTE) === 'inspector'
            ? 'inspector'
            : 'regular';
        registerSheet(node as HTMLStyleElement, origin);
      } else if (getCssRules((node as HTMLLinkElement).sheet)?.length) {
        registerSheet(node as HTMLLinkElement, 'user-agent');
      }
    }
    for (const sheet of adopted) registerSheet(sheet, 'regular');
    for (const [id, sheet] of this.#sheets) {
      if (!nextSheets.has(id)) sheet.fontFaceElement?.remove();
    }
    this.#sheets = nextSheets;
    this.#adoptedSheets = [...adopted];
    this.#dirty = false;
  }
}
