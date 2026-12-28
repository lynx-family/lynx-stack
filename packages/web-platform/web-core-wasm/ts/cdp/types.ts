// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The protocol as a client of the `./cdp` entry sees it: the methods with their
// parameters and results, the event, and the error `send` rejects with.
//
// Goal: a client written for `@lynx-js/web-core/cdp` works with either package,
// so the methods, the names of the types and the fields are that entry's. Three
// things differ. A rule can have the origin `user-agent`, since the engine's own
// sheet is among the matched rules. A highlight takes CDP's colors for the
// padding and the margin too. A `slot` has no `distributedNodes`, which the
// engine does not answer.

/** The x and y of four corners, from the top left one clockwise, in CSS pixels from the content box of the `LynxViewElement`. */
export type Quad = [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

export interface RGBA {
  r: number;
  g: number;
  b: number;
  a?: number;
}

export type ShadowRootType = 'user-agent' | 'open' | 'closed';

export interface CDPNode {
  /** Given on demand and never to a second node; an id from before a reset is refused. */
  nodeId: number;
  /** The same number as `nodeId`. */
  backendNodeId: number;
  parentId?: number;
  /** The DOM's `nodeType`. */
  nodeType: number;
  nodeName: string;
  localName: string;
  nodeValue: string;
  childNodeCount?: number;
  /** Absent below the depth asked for. */
  children?: CDPNode[];
  /** Each name followed by its value. */
  attributes?: string[];
  documentURL?: string;
  baseURL?: string;
  xmlVersion?: string;
  shadowRootType?: ShadowRootType;
  shadowRoots?: CDPNode[];
}

export interface BoxModel {
  content: Quad;
  padding: Quad;
  border: Quad;
  margin: Quad;
  /** The size of the border box, rounded. */
  width: number;
  height: number;
}

/** Zero-based lines and columns, in UTF-16 units. */
export interface SourceRange {
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
}

export interface CSSComputedStyleProperty {
  name: string;
  value: string;
}

export type StyleSheetOrigin = 'inspector' | 'regular' | 'user-agent';

export interface SelectorValue {
  text: string;
}

export interface SelectorList {
  selectors: SelectorValue[];
  text: string;
}

export interface CSSProperty {
  name: string;
  value: string;
  important?: boolean;
  text?: string;
}

export interface ShorthandEntry {
  name: string;
  value: string;
  important?: boolean;
}

export interface CSSStyle {
  /** Present where `CSS.setStyleTexts` takes it: an inline style and a sheet the session created. */
  styleSheetId?: string;
  cssProperties: CSSProperty[];
  shorthandEntries: ShorthandEntry[];
  cssText?: string;
}

export interface CSSRule {
  styleSheetId?: string;
  selectorList: SelectorList;
  origin: StyleSheetOrigin;
  style: CSSStyle;
}

export interface RuleMatch {
  rule: CSSRule;
  /** The indices of the selectors that match. */
  matchingSelectors: number[];
}

export interface StyleDeclarationEdit {
  styleSheetId: string;
  range: SourceRange;
  text: string;
}

export interface HighlightConfig {
  showInfo?: boolean;
  contentColor?: RGBA;
  /** Of the border box's outline. */
  borderColor?: RGBA;
  /** The padding is not colored without it. */
  paddingColor?: RGBA;
  /** The margin is not colored without it. */
  marginColor?: RGBA;
}

export interface Viewport {
  x: number;
  y: number;
  width: number;
  height: number;
  scale?: number;
}

/** A node by either of its ids, which must agree when both are given. */
export interface NodeReference {
  nodeId?: number;
  backendNodeId?: number;
}

export interface CDPCommand<P, R> {
  params: P;
  result: R;
}
export type EmptyResult = Record<string, never>;
export type EmptyCommand = CDPCommand<
  Record<string, unknown> | undefined,
  EmptyResult
>;

export interface CDPMethodMap {
  'DOM.enable': EmptyCommand;
  'DOM.disable': EmptyCommand;
  'DOM.getDocument': CDPCommand<
    { depth?: number; pierce?: boolean } | undefined,
    { root: CDPNode }
  >;
  'DOM.getNodeForLocation': CDPCommand<
    { x: number; y: number; includeUserAgentShadowDOM?: boolean },
    { backendNodeId: number; frameId: string; nodeId: number }
  >;
  'DOM.getBoxModel': CDPCommand<NodeReference, { model: BoxModel }>;
  'CSS.enable': EmptyCommand;
  'CSS.disable': EmptyCommand;
  'CSS.getComputedStyleForNode': CDPCommand<
    { nodeId: number },
    { computedStyle: CSSComputedStyleProperty[] }
  >;
  'CSS.getMatchedStylesForNode': CDPCommand<
    { nodeId: number },
    { inlineStyle?: CSSStyle; matchedCSSRules?: RuleMatch[] }
  >;
  'CSS.createStyleSheet': CDPCommand<
    { frameId?: string } | undefined,
    { styleSheetId: string }
  >;
  'CSS.setStyleSheetText': CDPCommand<
    { styleSheetId: string; text: string },
    { sourceMapURL?: string }
  >;
  'CSS.setStyleTexts': CDPCommand<
    { edits: StyleDeclarationEdit[] },
    { styles: CSSStyle[] }
  >;
  'Overlay.enable': EmptyCommand;
  'Overlay.disable': EmptyCommand;
  'Overlay.highlightNode': CDPCommand<
    NodeReference & { highlightConfig: HighlightConfig },
    EmptyResult
  >;
  'Overlay.hideHighlight': EmptyCommand;
  'Page.enable': EmptyCommand;
  'Page.disable': EmptyCommand;
  'Page.captureScreenshot': CDPCommand<
    | { format?: 'jpeg' | 'png' | 'webp'; quality?: number; clip?: Viewport }
    | undefined,
    { data: string }
  >;
}

export type CDPParams<M extends keyof CDPMethodMap> = CDPMethodMap[M]['params'];
export type CDPResult<M extends keyof CDPMethodMap> = CDPMethodMap[M]['result'];
export type CaptureScreenshotParams = NonNullable<
  CDPParams<'Page.captureScreenshot'>
>;
export type CaptureScreenshotResult = CDPResult<'Page.captureScreenshot'>;

export interface CDPEventMap {
  /** A card has loaded: every node id given before is refused from here. */
  'DOM.documentUpdated': EmptyResult;
}

/** The protocol's error: -32000 for what cannot be answered, -32601 for a method that is none, -32602 for invalid parameters. */
export class CDPProtocolError extends Error {
  readonly code: number;

  constructor(message: string, code = -32000) {
    super(message);
    this.name = 'CDPProtocolError';
    this.code = code;
  }
}

/** The attribute of the highlight's element, which is a child of the page's document element. */
export const CDP_OVERLAY_ATTRIBUTE = 'data-lynx-cdp-overlay';
