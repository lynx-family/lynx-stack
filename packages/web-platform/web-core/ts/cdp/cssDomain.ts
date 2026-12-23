// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  CDP_INSPECTOR_STYLE_ATTRIBUTE,
  CDP_OVERLAY_ATTRIBUTE,
  CDPProtocolError,
} from './types.js';
import type * as CDP from './types.js';

const CDP_FONTFACE_STYLE_ATTRIBUTE = 'data-lynx-cdp-fontface';
const INLINE_STYLE_ID_RE = /^inline:(\d+)$/;

type TransformFlags = [boolean, boolean, boolean, boolean];
type SheetSource = HTMLStyleElement | HTMLLinkElement | CSSStyleSheet;

interface TrackedSheet {
  id: string;
  origin: CDP.StyleSheetOrigin;
  source: SheetSource;
  fontFaceElement?: HTMLStyleElement;
  text: string;
  rules: Array<CDP.CSSRule | undefined>;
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
  #nextSheetId = 0;

  constructor(private readonly dom: CDP.DOMNodeResolver) {}

  enable(): Record<string, never> {
    return {};
  }

  disable(): Record<string, never> {
    return {};
  }

  getComputedStyleForNode(
    params: CDP.GetComputedStyleForNodeParams,
  ): CDP.GetComputedStyleForNodeResult {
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
    params: CDP.GetMatchedStylesForNodeParams,
  ): Promise<CDP.GetMatchedStylesForNodeResult> {
    const element = this.dom.resolveElement({ nodeId: params?.nodeId });
    this.#syncStyleSheets();
    const matchedCSSRules: CDP.RuleMatch[] = [];
    for (const sheet of this.#sheets.values()) {
      for (const rule of sheet.rules) {
        if (!rule) continue;
        try {
          if (element.matches(rule.selectorList.text)) {
            matchedCSSRules.push({ rule, matchingSelectors: [0] });
          }
        } catch {
          // Ignore selectors that cannot be evaluated via Element.matches.
        }
      }
    }
    return { inlineStyle: this.#buildInlineStyle(element), matchedCSSRules };
  }

  createStyleSheet(
    _params?: CDP.CreateStyleSheetParams,
  ): CDP.CreateStyleSheetResult {
    const lynxView = this.dom.lynxView;
    const styleElement = lynxView.ownerDocument.createElement('style');
    styleElement.setAttribute(CDP_INSPECTOR_STYLE_ATTRIBUTE, 'inspector');
    (lynxView.shadowRoot ?? lynxView).appendChild(styleElement);
    this.#createdInspectors.add(styleElement);
    this.#syncStyleSheets();
    return { styleSheetId: this.#sourceToId.get(styleElement)! };
  }

  async setStyleSheetText(
    params: CDP.SetStyleSheetTextParams,
  ): Promise<CDP.SetStyleSheetTextResult> {
    if (
      typeof params?.styleSheetId !== 'string'
      || typeof params?.text !== 'string'
    ) {
      throw new CDPProtocolError('Invalid styleSheetId or text', -32602);
    }
    this.#syncStyleSheets();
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
    params: CDP.SetStyleTextsParams,
  ): Promise<CDP.SetStyleTextsResult> {
    if (!Array.isArray(params?.edits)) {
      throw new CDPProtocolError('edits must be an array', -32602);
    }
    this.#syncStyleSheets();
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
        ? this.dom.resolveElement({ backendNodeId: Number(inlineMatch[1]) })
        : this.#getEditableSheet(edit.styleSheetId);
      const transformed = await transformDeclarations(
        edit.text,
        transforms,
        lynxView.ownerDocument,
      );
      const baseText = 'nodeType' in target
        ? (target.getAttribute('style') ?? '')
        : target.text;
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
      return target.rules[ruleIndex]?.style
        ?? buildStyle(edit.styleSheetId, null, '');
    });
    return { styles };
  }

  onDocumentUpdated(): void {
    const lynxView = this.dom.lynxView;
    for (const sheet of this.#sheets.values()) {
      sheet.fontFaceElement?.remove();
    }
    const fontFaceSelector = `:scope > style[${CDP_FONTFACE_STYLE_ATTRIBUTE}]`;
    for (const el of lynxView.querySelectorAll(fontFaceSelector)) {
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

  #applySheetText(sheet: TrackedSheet, cssText: string): void {
    if ('replaceSync' in sheet.source) {
      sheet.source.replaceSync(cssText);
    } else {
      (sheet.source as HTMLStyleElement).textContent = cssText;
    }
    this.#indexSheet(sheet);
  }

  #buildInlineStyle(element: Element): CDP.CSSStyle {
    const cssText = element.getAttribute('style') ?? '';
    const styleSheetId = `inline:${this.dom.getBackendNodeId(element)}`;
    return buildStyle(styleSheetId, (element as HTMLElement).style, cssText);
  }

  #indexSheet(sheet: TrackedSheet): void {
    const cssSheet = 'sheet' in sheet.source
      ? sheet.source.sheet
      : sheet.source;
    const cssRules = getCssRules(cssSheet);
    sheet.rules = Array.from(cssRules ?? [], (rule) => {
      if (rule.type !== 1) return undefined;
      const styleRule = rule as CSSStyleRule;
      const selectorText = styleRule.selectorText;
      return {
        styleSheetId: sheet.id,
        origin: sheet.origin,
        selectorList: {
          selectors: [{ text: selectorText }],
          text: selectorText,
        },
        style: buildStyle(sheet.id, styleRule.style, styleRule.style.cssText),
      };
    });
    sheet.text = 'nodeType' in sheet.source
      ? (sheet.source.textContent ?? '')
      : Array.from(cssRules ?? [], (rule) => rule.cssText).join('\n');
  }

  #syncStyleSheets(): void {
    const lynxView = this.dom.lynxView;
    const shadowRoot = lynxView.shadowRoot;
    const root = shadowRoot ?? lynxView;
    const nextSheets = new Map<string, TrackedSheet>();

    const registerSheet = (
      source: SheetSource,
      origin: CDP.StyleSheetOrigin,
    ) => {
      const id = this.#sourceToId.get(source)
        ?? `${origin}-stylesheet-${++this.#nextSheetId}`;
      const sheet = this.#sheets.get(id)
        ?? { id, origin, source, text: '', rules: [] };
      this.#sourceToId.set(source, id);
      this.#indexSheet(sheet);
      nextSheets.set(id, sheet);
    };

    for (const node of root.querySelectorAll('style,link[rel="stylesheet"]')) {
      if (
        node.closest(`[${CDP_OVERLAY_ATTRIBUTE}]`)
        || node.hasAttribute(CDP_FONTFACE_STYLE_ATTRIBUTE)
      ) {
        continue;
      }
      if (node.localName === 'style') {
        const origin: CDP.StyleSheetOrigin =
          node.hasAttribute(CDP_INSPECTOR_STYLE_ATTRIBUTE)
            ? 'inspector'
            : 'regular';
        registerSheet(node as HTMLStyleElement, origin);
      } else {
        const link = node as HTMLLinkElement;
        if (getCssRules(link.sheet)?.length) registerSheet(link, 'user-agent');
      }
    }

    for (const adopted of shadowRoot?.adoptedStyleSheets ?? []) {
      registerSheet(adopted, 'regular');
    }

    for (const [id, sheet] of this.#sheets) {
      if (!nextSheets.has(id)) sheet.fontFaceElement?.remove();
    }
    this.#sheets = nextSheets;
  }
}
