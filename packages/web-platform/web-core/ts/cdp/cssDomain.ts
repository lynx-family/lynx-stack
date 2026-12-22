// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  compileLynxStyleSheet,
  getLynxViewTransformFlags,
  type ParsedStyleSheetRule,
  parseInlineStyle,
  parseStyleSheetRules,
  spliceSourceRange,
  transformLynxInlineStyle,
  validateSourceRange,
} from './lynxCssCompiler.js';
import {
  CDP_INSPECTOR_STYLE_ATTRIBUTE,
  CDP_OVERLAY_ATTRIBUTE,
  CDPProtocolError,
  type CreateStyleSheetParams,
  type CreateStyleSheetResult,
  type CSSComputedStyleProperty,
  type CSSStyle,
  type DOMNodeResolver,
  type GetComputedStyleForNodeParams,
  type GetComputedStyleForNodeResult,
  type GetMatchedStylesForNodeParams,
  type GetMatchedStylesForNodeResult,
  type InheritedStyleEntry,
  type PseudoElementMatches,
  type RuleMatch,
  type SetStyleSheetTextParams,
  type SetStyleSheetTextResult,
  type SetStyleTextsParams,
  type SetStyleTextsResult,
  type StyleDeclarationEdit,
  type StyleSheetOrigin,
} from './types.js';

const CDP_FONTFACE_STYLE_ATTRIBUTE = 'data-lynx-cdp-fontface';
const INLINE_STYLESHEET_PREFIX = 'inline:';
const INLINE_STYLESHEET_REGEX = /^inline:(\d+)$/;

type TrackedStyleSheetSourceMode = 'lynx-source' | 'decoded-web-css';

interface TrackedStyleSheet {
  styleSheetId: string;
  origin: StyleSheetOrigin;
  sourceMode: TrackedStyleSheetSourceMode;
  sourceText: string;
  appliedText: string;
  entryName?: string;
  element?: HTMLStyleElement;
  cssStyleSheet?: CSSStyleSheet;
  readonly: boolean;
  fontFaceElement?: HTMLStyleElement;
  rules: ParsedStyleSheetRule[];
}

interface InlineStyleCacheEntry {
  sourceText: string;
  appliedText: string;
}

interface ParsedPseudoElementSelector {
  baseSelector: string;
  pseudoType: string;
  pseudoIdentifier?: string;
}

function serializeCssStyleSheet(sheet: CSSStyleSheet | null): string {
  if (!sheet) {
    return '';
  }
  try {
    const rules = sheet.cssRules;
    if (!rules || rules.length === 0) {
      return '';
    }
    const parts: string[] = [];
    for (let i = 0; i < rules.length; i++) {
      const rule = rules[i];
      if (rule) {
        parts.push(rule.cssText);
      }
    }
    return parts.join('\n');
  } catch {
    return '';
  }
}

function readStyleElementText(styleEl: HTMLStyleElement): string {
  const rawText = styleEl.textContent ?? '';
  if (rawText.trim().length > 0) {
    return rawText;
  }
  const cssomText = serializeCssStyleSheet(styleEl.sheet);
  return cssomText.length > 0 ? cssomText : rawText;
}

function splitPseudoElementSelector(
  selector: string,
): ParsedPseudoElementSelector | null {
  const trimmed = selector.trim();
  if (!trimmed) {
    return null;
  }

  // Handle Lynx's transformed `::part(input)::placeholder` (or generic
  // `::part(...)::placeholder`) as the `placeholder` pseudo-element.
  const partPlaceholderMatch = /::part\([^)]*\)::placeholder\s*$/i.exec(
    trimmed,
  );
  if (partPlaceholderMatch) {
    const base = trimmed.slice(0, partPlaceholderMatch.index).trim();
    return {
      baseSelector: base || '*',
      pseudoType: 'placeholder',
    };
  }

  // Standard double-colon pseudo-element at the end of a selector.
  const doubleColonMatch =
    /(?:::part\([^)]*\))*::([a-zA-Z-]+)(?:\(([^)]*)\))?\s*$/.exec(trimmed);
  if (doubleColonMatch) {
    const base = trimmed.slice(0, doubleColonMatch.index).trim();
    const pseudoType = doubleColonMatch[1]!.toLowerCase();
    const pseudoIdentifier = doubleColonMatch[2]?.trim() || undefined;
    return {
      baseSelector: base || '*',
      pseudoType,
      ...(pseudoIdentifier ? { pseudoIdentifier } : {}),
    };
  }

  // Legacy CSS2 single-colon pseudo-elements (`:before`, `:after`, etc.).
  const legacySingleColonMatch =
    /(?<!:):(before|after|first-line|first-letter)\s*$/i.exec(trimmed);
  if (legacySingleColonMatch) {
    const base = trimmed.slice(0, legacySingleColonMatch.index).trim();
    return {
      baseSelector: base || '*',
      pseudoType: legacySingleColonMatch[1]!.toLowerCase(),
    };
  }

  return null;
}

function safeMatches(el: Element, selector: string): boolean {
  const trimmed = selector.trim();
  if (!trimmed) {
    return false;
  }
  try {
    return el.matches(trimmed);
  } catch {
    return false;
  }
}

function findRuleStyleAtOffset(
  rules: ParsedStyleSheetRule[],
  offset: number,
): CSSStyle | undefined {
  for (const rule of rules) {
    if (
      offset >= rule.blockInnerStartOffset
      && offset <= rule.blockInnerEndOffset
    ) {
      return rule.cdpRule.style;
    }
  }
  return undefined;
}

/**
 * CDP `CSS` domain implementation scoped to a single `<lynx-view>` instance.
 */
export class CSSDomain {
  readonly #dom: DOMNodeResolver;
  readonly #sheetsById = new Map<string, TrackedStyleSheet>();
  #elementToId = new WeakMap<Element, string>();
  #cssSheetToId = new WeakMap<CSSStyleSheet, string>();
  #inlineStyleCache = new WeakMap<Element, InlineStyleCacheEntry>();
  readonly #createdInspectorElements = new Set<HTMLStyleElement>();
  #orderedIds: string[] = [];
  #nextRegularSheetId = 0;
  #nextInspectorSheetId = 0;

  constructor(dom: DOMNodeResolver) {
    this.#dom = dom;
  }

  enable(): Record<string, never> {
    return {};
  }

  disable(): Record<string, never> {
    return {};
  }

  getComputedStyleForNode(
    params: GetComputedStyleForNodeParams,
  ): GetComputedStyleForNodeResult {
    const el = this.#dom.resolveElement({ nodeId: params?.nodeId });
    const win = el.ownerDocument.defaultView ?? window;
    const style = win.getComputedStyle(el);
    const computedStyle: CSSComputedStyleProperty[] = [];
    const seen = new Set<string>();

    for (let i = 0; i < style.length; i++) {
      const name = style.item(i);
      if (!name || seen.has(name)) {
        continue;
      }
      seen.add(name);
      computedStyle.push({
        name,
        value: style.getPropertyValue(name),
      });
    }

    // JSDOM's `getComputedStyle` may omit inline custom properties (`--*`).
    // Surface any inline custom properties that were not already enumerated.
    const inlineStyle = (el as HTMLElement).style;
    if (inlineStyle) {
      for (let i = 0; i < inlineStyle.length; i++) {
        const name = inlineStyle.item(i);
        if (!name || !name.startsWith('--') || seen.has(name)) {
          continue;
        }
        const value = style.getPropertyValue(name)
          || inlineStyle.getPropertyValue(name);
        seen.add(name);
        computedStyle.push({ name, value });
      }
    }

    const rawStyleAttr = el.getAttribute('style');
    if (rawStyleAttr && rawStyleAttr.includes('--')) {
      const customPropRegex = /(?:^|;)\s*(--[a-zA-Z0-9_-]+)\s*:\s*([^;]+)/g;
      let match: RegExpExecArray | null = customPropRegex.exec(rawStyleAttr);
      while (match) {
        const name = match[1]!;
        if (!seen.has(name)) {
          const value = style.getPropertyValue(name)
            || inlineStyle?.getPropertyValue(name)
            || match[2]!.trim();
          seen.add(name);
          computedStyle.push({ name, value });
        }
        match = customPropRegex.exec(rawStyleAttr);
      }
    }

    return { computedStyle };
  }

  async getMatchedStylesForNode(
    params: GetMatchedStylesForNodeParams,
  ): Promise<GetMatchedStylesForNodeResult> {
    const el = this.#dom.resolveElement({ nodeId: params?.nodeId });
    await this.#syncStyleSheets();

    const inlineStyle = await this.#getElementInlineStyle(el);
    const { matchedCSSRules, pseudoElements } = this.#matchElementRules(
      el,
      true,
    );

    const inherited: InheritedStyleEntry[] = [];
    let ancestor = el.parentElement;
    while (ancestor && this.#isInsideShadowTree(ancestor)) {
      const ancestorInlineStyle = await this.#getElementInlineStyle(ancestor);
      const ancestorMatches = this.#matchElementRules(ancestor, false);
      inherited.push({
        inlineStyle: ancestorInlineStyle,
        matchedCSSRules: ancestorMatches.matchedCSSRules,
      });
      ancestor = ancestor.parentElement;
    }

    return {
      inlineStyle,
      attributesStyle: {
        cssProperties: [],
        shorthandEntries: [],
      },
      matchedCSSRules,
      pseudoElements,
      inherited,
    };
  }

  createStyleSheet(
    _params?: CreateStyleSheetParams,
  ): CreateStyleSheetResult {
    const doc = this.#dom.lynxView.ownerDocument;
    const container = this.#getStyleContainer();
    const styleEl = doc.createElement('style');
    styleEl.setAttribute(CDP_INSPECTOR_STYLE_ATTRIBUTE, 'inspector');
    container.appendChild(styleEl);

    const styleSheetId = `inspector-stylesheet-${++this.#nextInspectorSheetId}`;
    const tracked: TrackedStyleSheet = {
      styleSheetId,
      origin: 'inspector',
      sourceMode: 'lynx-source',
      sourceText: '',
      appliedText: '',
      element: styleEl,
      readonly: false,
      rules: [],
    };

    this.#sheetsById.set(styleSheetId, tracked);
    this.#elementToId.set(styleEl, styleSheetId);
    this.#createdInspectorElements.add(styleEl);
    this.#orderedIds.push(styleSheetId);

    return { styleSheetId };
  }

  async setStyleSheetText(
    params: SetStyleSheetTextParams,
  ): Promise<SetStyleSheetTextResult> {
    if (
      !params
      || typeof params.styleSheetId !== 'string'
      || typeof params.text !== 'string'
    ) {
      throw new CDPProtocolError(
        'Invalid params: styleSheetId and text must be strings',
        -32602,
      );
    }

    const { styleSheetId, text } = params;
    if (styleSheetId.startsWith(INLINE_STYLESHEET_PREFIX)) {
      throw new CDPProtocolError('No style sheet with given id found', -32000);
    }

    await this.#syncStyleSheets();
    const sheet = this.#sheetsById.get(styleSheetId);
    if (!sheet) {
      throw new CDPProtocolError('No style sheet with given id found', -32000);
    }
    if (sheet.readonly || sheet.origin === 'user-agent') {
      throw new CDPProtocolError('Style sheet cannot be edited', -32000);
    }

    const flags = getLynxViewTransformFlags(this.#dom.lynxView);
    const isInspectorStyleSheet = sheet.origin === 'inspector';
    const compiled = await compileLynxStyleSheet(text, {
      enableCSSSelector: true,
      entryName: sheet.entryName,
      isInspectorStyleSheet,
      ...flags,
    });

    if (sheet.element) {
      sheet.element.textContent = compiled.styleContent;
      sheet.appliedText = compiled.styleContent;
    } else if (sheet.cssStyleSheet) {
      sheet.cssStyleSheet.replaceSync(compiled.styleContent);
      sheet.appliedText = serializeCssStyleSheet(sheet.cssStyleSheet);
    }

    this.#syncFontFaceElement(sheet, compiled.fontFaceContent);

    sheet.sourceMode = 'lynx-source';
    sheet.sourceText = text;
    sheet.rules = await parseStyleSheetRules(
      text,
      styleSheetId,
      sheet.origin,
      {
        sourceMode: 'lynx-source',
        entryName: sheet.entryName,
        isInspectorStyleSheet,
      },
    );

    return {};
  }

  async setStyleTexts(
    params: SetStyleTextsParams,
  ): Promise<SetStyleTextsResult> {
    if (!params || !Array.isArray(params.edits)) {
      throw new CDPProtocolError(
        'Invalid params: edits must be an array',
        -32602,
      );
    }

    await this.#syncStyleSheets();

    const flags = getLynxViewTransformFlags(this.#dom.lynxView);
    const doc = this.#dom.lynxView.ownerDocument;

    interface PreparedInlineEdit {
      kind: 'inline';
      edit: StyleDeclarationEdit;
      element: Element;
    }
    interface PreparedSheetEdit {
      kind: 'sheet';
      edit: StyleDeclarationEdit;
      sheet: TrackedStyleSheet;
      transformedDecl?: string;
    }
    type PreparedEdit = PreparedInlineEdit | PreparedSheetEdit;

    // Transactional pre-validation: validate every target and SourceRange
    // against simulated sequential text before mutating any DOM state.
    const simulatedTexts = new Map<string, string>();
    const prepared: PreparedEdit[] = [];

    for (const edit of params.edits) {
      if (
        !edit
        || typeof edit.styleSheetId !== 'string'
        || typeof edit.text !== 'string'
        || !edit.range
      ) {
        throw new CDPProtocolError('Invalid style declaration edit', -32602);
      }

      if (edit.styleSheetId.startsWith(INLINE_STYLESHEET_PREFIX)) {
        const match = INLINE_STYLESHEET_REGEX.exec(edit.styleSheetId);
        if (!match) {
          throw new CDPProtocolError(
            'No style sheet with given id found',
            -32000,
          );
        }
        const backendNodeId = Number(match[1]);
        const element = this.#dom.resolveElement({ backendNodeId });
        const currentText = simulatedTexts.has(edit.styleSheetId)
          ? simulatedTexts.get(edit.styleSheetId)!
          : this.#getInlineStyleSourceText(element);
        const nextText = spliceSourceRange(currentText, edit.range, edit.text);
        simulatedTexts.set(edit.styleSheetId, nextText);
        prepared.push({ kind: 'inline', edit, element });
      } else {
        const sheet = this.#sheetsById.get(edit.styleSheetId);
        if (!sheet) {
          throw new CDPProtocolError(
            'No style sheet with given id found',
            -32000,
          );
        }
        if (sheet.readonly || sheet.origin === 'user-agent') {
          throw new CDPProtocolError('Style sheet cannot be edited', -32000);
        }
        const currentText = simulatedTexts.has(edit.styleSheetId)
          ? simulatedTexts.get(edit.styleSheetId)!
          : sheet.sourceText;
        let replacement = edit.text;
        let transformedDecl: string | undefined;
        if (sheet.sourceMode === 'decoded-web-css') {
          transformedDecl = await transformLynxInlineStyle(
            edit.text,
            flags,
            doc,
          );
          replacement = transformedDecl;
        }
        const nextText = spliceSourceRange(
          currentText,
          edit.range,
          replacement,
        );
        simulatedTexts.set(edit.styleSheetId, nextText);
        prepared.push({ kind: 'sheet', edit, sheet, transformedDecl });
      }
    }

    // Apply edits sequentially now that all targets and ranges are validated.
    const resultStyles: CSSStyle[] = [];

    for (const item of prepared) {
      if (item.kind === 'inline') {
        const { edit, element } = item;
        const currentSource = this.#getInlineStyleSourceText(element);
        const nextSource = spliceSourceRange(
          currentSource,
          edit.range,
          edit.text,
        );
        const appliedWebStyle = await transformLynxInlineStyle(
          nextSource,
          flags,
          element.ownerDocument,
        );
        if (nextSource.trim() === '') {
          element.removeAttribute('style');
        } else {
          element.setAttribute('style', appliedWebStyle);
        }
        this.#inlineStyleCache.set(element, {
          sourceText: nextSource,
          appliedText: element.getAttribute('style') ?? '',
        });
        resultStyles.push(
          await parseInlineStyle(nextSource, edit.styleSheetId),
        );
      } else {
        const { edit, sheet, transformedDecl } = item;
        const { startOffset } = validateSourceRange(
          sheet.sourceText,
          edit.range,
        );

        if (sheet.sourceMode === 'lynx-source') {
          const nextSourceText = spliceSourceRange(
            sheet.sourceText,
            edit.range,
            edit.text,
          );
          await this.setStyleSheetText({
            styleSheetId: edit.styleSheetId,
            text: nextSourceText,
          });
          const matchedStyle = findRuleStyleAtOffset(sheet.rules, startOffset);
          resultStyles.push(
            matchedStyle
              ?? await parseInlineStyle(edit.text, edit.styleSheetId),
          );
        } else {
          // `decoded-web-css`: transform ONLY the edited declaration text to
          // avoid double-scoping or clobbering pre-decoded rules in the sheet.
          const replacement = transformedDecl ?? '';
          const nextWebCss = spliceSourceRange(
            sheet.sourceText,
            edit.range,
            replacement,
          );
          if (sheet.element) {
            sheet.element.textContent = nextWebCss;
            sheet.appliedText = nextWebCss;
          } else if (sheet.cssStyleSheet) {
            sheet.cssStyleSheet.replaceSync(nextWebCss);
            sheet.appliedText = serializeCssStyleSheet(sheet.cssStyleSheet);
          }
          sheet.sourceText = nextWebCss;
          sheet.rules = await parseStyleSheetRules(
            nextWebCss,
            edit.styleSheetId,
            sheet.origin,
            { sourceMode: 'decoded-web-css' },
          );
          const matchedStyle = findRuleStyleAtOffset(sheet.rules, startOffset);
          resultStyles.push(
            matchedStyle
              ?? await parseInlineStyle(replacement, edit.styleSheetId),
          );
        }
      }
    }

    return { styles: resultStyles };
  }

  onDocumentUpdated(): void {
    for (const sheet of this.#sheetsById.values()) {
      if (sheet.fontFaceElement) {
        sheet.fontFaceElement.remove();
        sheet.fontFaceElement = undefined;
      }
    }
    // Remove any orphaned paired `@font-face` elements on the host light DOM.
    const orphanedFontFaces = this.#dom.lynxView.querySelectorAll(
      `style[${CDP_FONTFACE_STYLE_ATTRIBUTE}]`,
    );
    for (let i = 0; i < orphanedFontFaces.length; i++) {
      const el = orphanedFontFaces[i];
      if (el && el.parentNode === this.#dom.lynxView) {
        el.remove();
      }
    }
    this.#sheetsById.clear();
    this.#orderedIds = [];
    this.#elementToId = new WeakMap();
    this.#cssSheetToId = new WeakMap();
    this.#inlineStyleCache = new WeakMap();
  }

  dispose(): void {
    for (const styleEl of this.#createdInspectorElements) {
      if (styleEl.isConnected || styleEl.parentNode) {
        styleEl.remove();
      }
    }
    this.#createdInspectorElements.clear();
    this.onDocumentUpdated();
  }

  #getStyleContainer(): ShadowRoot | HTMLElement {
    return this.#dom.lynxView.shadowRoot ?? this.#dom.lynxView;
  }

  #isInsideShadowTree(node: Node): boolean {
    const shadowRoot = this.#dom.lynxView.shadowRoot;
    if (shadowRoot) {
      return node.getRootNode() === shadowRoot && node !== shadowRoot;
    }
    return this.#dom.lynxView.contains(node) && node !== this.#dom.lynxView;
  }

  #getInlineStyleSourceText(el: Element): string {
    const domStyle = el.getAttribute('style') ?? '';
    const cached = this.#inlineStyleCache.get(el);
    if (cached && cached.appliedText === domStyle) {
      return cached.sourceText;
    }
    return domStyle;
  }

  #getElementInlineStyle(el: Element): Promise<CSSStyle> {
    const styleSheetId = `${INLINE_STYLESHEET_PREFIX}${
      this.#dom.getBackendNodeId(el)
    }`;
    const sourceText = this.#getInlineStyleSourceText(el);
    return parseInlineStyle(sourceText, styleSheetId);
  }

  #syncFontFaceElement(
    sheet: TrackedStyleSheet,
    fontFaceContent: string,
  ): void {
    if (fontFaceContent.trim().length > 0) {
      if (!sheet.fontFaceElement) {
        const fontFaceEl = this.#dom.lynxView.ownerDocument.createElement(
          'style',
        );
        fontFaceEl.setAttribute(
          CDP_FONTFACE_STYLE_ATTRIBUTE,
          sheet.styleSheetId,
        );
        this.#dom.lynxView.appendChild(fontFaceEl);
        sheet.fontFaceElement = fontFaceEl;
      }
      sheet.fontFaceElement.textContent = fontFaceContent;
    } else if (sheet.fontFaceElement) {
      sheet.fontFaceElement.remove();
      sheet.fontFaceElement = undefined;
    }
  }

  async #syncStyleSheets(): Promise<void> {
    const container = this.#getStyleContainer();
    const activeIds: string[] = [];
    const activeIdSet = new Set<string>();

    // 1. Scan `<style>` and `<link rel="stylesheet">` elements in DOM order.
    const domStyleNodes = container.querySelectorAll(
      'style, link[rel="stylesheet"]',
    );
    for (let i = 0; i < domStyleNodes.length; i++) {
      const node = domStyleNodes[i]!;
      if (node.closest?.(`[${CDP_OVERLAY_ATTRIBUTE}]`)) {
        continue;
      }
      if (node.hasAttribute(CDP_FONTFACE_STYLE_ATTRIBUTE)) {
        continue;
      }

      const tagName = node.tagName.toLowerCase();
      if (tagName === 'style') {
        const styleEl = node as HTMLStyleElement;
        const isInspector = styleEl.hasAttribute(CDP_INSPECTOR_STYLE_ATTRIBUTE);
        const existingId = this.#elementToId.get(styleEl);
        const existing = existingId
          ? this.#sheetsById.get(existingId)
          : undefined;
        const currentText = readStyleElementText(styleEl);

        if (existing) {
          if (existing.sourceMode === 'lynx-source') {
            // Preserve authored Lynx CSS unless the DOM `<style>` was mutated
            // externally out from under CDP.
            if (currentText !== existing.appliedText) {
              existing.sourceMode = 'decoded-web-css';
              existing.sourceText = currentText;
              existing.appliedText = currentText;
              existing.rules = await parseStyleSheetRules(
                currentText,
                existing.styleSheetId,
                existing.origin,
                { sourceMode: 'decoded-web-css' },
              );
            }
          } else if (currentText !== existing.sourceText) {
            existing.sourceText = currentText;
            existing.appliedText = currentText;
            existing.rules = await parseStyleSheetRules(
              currentText,
              existing.styleSheetId,
              existing.origin,
              { sourceMode: 'decoded-web-css' },
            );
          }
          activeIds.push(existing.styleSheetId);
          activeIdSet.add(existing.styleSheetId);
        } else {
          const origin: StyleSheetOrigin = isInspector
            ? 'inspector'
            : 'regular';
          const styleSheetId = isInspector
            ? `inspector-stylesheet-${++this.#nextInspectorSheetId}`
            : `stylesheet-${++this.#nextRegularSheetId}`;
          const entryName = styleEl.getAttribute('name') ?? undefined;
          const rules = await parseStyleSheetRules(
            currentText,
            styleSheetId,
            origin,
            { sourceMode: 'decoded-web-css' },
          );
          const tracked: TrackedStyleSheet = {
            styleSheetId,
            origin,
            sourceMode: 'decoded-web-css',
            sourceText: currentText,
            appliedText: currentText,
            entryName,
            element: styleEl,
            readonly: false,
            rules,
          };
          this.#sheetsById.set(styleSheetId, tracked);
          this.#elementToId.set(styleEl, styleSheetId);
          activeIds.push(styleSheetId);
          activeIdSet.add(styleSheetId);
        }
      } else if (tagName === 'link') {
        const linkEl = node as HTMLLinkElement;
        let linkSheet: CSSStyleSheet | null = null;
        try {
          linkSheet = linkEl.sheet;
        } catch {
          linkSheet = null;
        }
        const cssText = serializeCssStyleSheet(linkSheet);
        if (!cssText) {
          continue;
        }
        const existingId = this.#elementToId.get(linkEl);
        const existing = existingId
          ? this.#sheetsById.get(existingId)
          : undefined;

        if (existing) {
          if (cssText !== existing.sourceText) {
            existing.sourceText = cssText;
            existing.appliedText = cssText;
            existing.rules = await parseStyleSheetRules(
              cssText,
              existing.styleSheetId,
              existing.origin,
              { sourceMode: 'decoded-web-css' },
            );
          }
          activeIds.push(existing.styleSheetId);
          activeIdSet.add(existing.styleSheetId);
        } else {
          const styleSheetId = `ua-stylesheet-${++this.#nextRegularSheetId}`;
          const rules = await parseStyleSheetRules(
            cssText,
            styleSheetId,
            'user-agent',
            { sourceMode: 'decoded-web-css' },
          );
          const tracked: TrackedStyleSheet = {
            styleSheetId,
            origin: 'user-agent',
            sourceMode: 'decoded-web-css',
            sourceText: cssText,
            appliedText: cssText,
            cssStyleSheet: linkSheet ?? undefined,
            readonly: true,
            rules,
          };
          this.#sheetsById.set(styleSheetId, tracked);
          this.#elementToId.set(linkEl, styleSheetId);
          activeIds.push(styleSheetId);
          activeIdSet.add(styleSheetId);
        }
      }
    }

    // 2. Scan `shadowRoot.adoptedStyleSheets` (applied after DOM sheets).
    const shadowRoot = this.#dom.lynxView.shadowRoot;
    const adopted = shadowRoot?.adoptedStyleSheets;
    if (adopted && adopted.length > 0) {
      for (let i = 0; i < adopted.length; i++) {
        const cssSheet = adopted[i];
        if (!cssSheet) {
          continue;
        }
        const currentText = serializeCssStyleSheet(cssSheet);
        const existingId = this.#cssSheetToId.get(cssSheet);
        const existing = existingId
          ? this.#sheetsById.get(existingId)
          : undefined;

        if (existing) {
          if (existing.sourceMode === 'lynx-source') {
            if (currentText !== existing.appliedText) {
              existing.sourceMode = 'decoded-web-css';
              existing.sourceText = currentText;
              existing.appliedText = currentText;
              existing.rules = await parseStyleSheetRules(
                currentText,
                existing.styleSheetId,
                existing.origin,
                { sourceMode: 'decoded-web-css' },
              );
            }
          } else if (currentText !== existing.sourceText) {
            existing.sourceText = currentText;
            existing.appliedText = currentText;
            existing.rules = await parseStyleSheetRules(
              currentText,
              existing.styleSheetId,
              existing.origin,
              { sourceMode: 'decoded-web-css' },
            );
          }
          activeIds.push(existing.styleSheetId);
          activeIdSet.add(existing.styleSheetId);
        } else {
          const styleSheetId = `adopted-stylesheet-${++this
            .#nextRegularSheetId}`;
          const rules = await parseStyleSheetRules(
            currentText,
            styleSheetId,
            'regular',
            { sourceMode: 'decoded-web-css' },
          );
          const tracked: TrackedStyleSheet = {
            styleSheetId,
            origin: 'regular',
            sourceMode: 'decoded-web-css',
            sourceText: currentText,
            appliedText: currentText,
            cssStyleSheet: cssSheet,
            readonly: false,
            rules,
          };
          this.#sheetsById.set(styleSheetId, tracked);
          this.#cssSheetToId.set(cssSheet, styleSheetId);
          activeIds.push(styleSheetId);
          activeIdSet.add(styleSheetId);
        }
      }
    }

    // 3. Prune sheets that are no longer attached to the shadow root.
    for (const [id, sheet] of Array.from(this.#sheetsById.entries())) {
      if (!activeIdSet.has(id)) {
        if (sheet.fontFaceElement) {
          sheet.fontFaceElement.remove();
          sheet.fontFaceElement = undefined;
        }
        this.#sheetsById.delete(id);
      }
    }

    this.#orderedIds = activeIds;
  }

  #matchElementRules(
    targetEl: Element,
    includePseudo: boolean,
  ): {
    matchedCSSRules: RuleMatch[];
    pseudoElements: PseudoElementMatches[];
  } {
    const matchedCSSRules: RuleMatch[] = [];
    const pseudoGroups = new Map<string, PseudoElementMatches>();

    for (const id of this.#orderedIds) {
      const sheet = this.#sheetsById.get(id);
      if (!sheet) {
        continue;
      }
      for (const parsedRule of sheet.rules) {
        const matchingSelectors: number[] = [];
        const pseudoMatchesForRule = new Map<
          string,
          {
            pseudoType: string;
            pseudoIdentifier?: string;
            indices: number[];
          }
        >();

        for (let i = 0; i < parsedRule.selectors.length; i++) {
          const sel = parsedRule.selectors[i]!;
          const pseudo = splitPseudoElementSelector(sel.transformedSelector);
          if (pseudo) {
            if (
              includePseudo && safeMatches(targetEl, pseudo.baseSelector)
            ) {
              const groupKey = pseudo.pseudoIdentifier
                ? `${pseudo.pseudoType}(${pseudo.pseudoIdentifier})`
                : pseudo.pseudoType;
              let entry = pseudoMatchesForRule.get(groupKey);
              if (!entry) {
                entry = {
                  pseudoType: pseudo.pseudoType,
                  pseudoIdentifier: pseudo.pseudoIdentifier,
                  indices: [],
                };
                pseudoMatchesForRule.set(groupKey, entry);
              }
              entry.indices.push(i);
            }
          } else if (safeMatches(targetEl, sel.transformedSelector)) {
            matchingSelectors.push(i);
          }
        }

        if (matchingSelectors.length > 0) {
          matchedCSSRules.push({
            rule: parsedRule.cdpRule,
            matchingSelectors,
          });
        }

        if (includePseudo && pseudoMatchesForRule.size > 0) {
          for (const [groupKey, matchInfo] of pseudoMatchesForRule.entries()) {
            let group = pseudoGroups.get(groupKey);
            if (!group) {
              group = {
                pseudoType: matchInfo.pseudoType,
                ...(matchInfo.pseudoIdentifier
                  ? { pseudoIdentifier: matchInfo.pseudoIdentifier }
                  : {}),
                matches: [],
              };
              pseudoGroups.set(groupKey, group);
            }
            group.matches.push({
              rule: parsedRule.cdpRule,
              matchingSelectors: matchInfo.indices,
            });
          }
        }
      }
    }

    return {
      matchedCSSRules,
      pseudoElements: Array.from(pseudoGroups.values()),
    };
  }
}
