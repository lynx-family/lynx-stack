// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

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

export interface BackendNode {
  nodeType: number;
  nodeName: string;
  backendNodeId: number;
}

export type ShadowRootType = 'user-agent' | 'open' | 'closed';

export interface CDPNode {
  nodeId: number;
  parentId?: number;
  backendNodeId: number;
  nodeType: number;
  nodeName: string;
  localName: string;
  nodeValue: string;
  childNodeCount?: number;
  children?: CDPNode[];
  attributes?: string[];
  documentURL?: string;
  baseURL?: string;
  xmlVersion?: string;
  shadowRootType?: ShadowRootType;
  shadowRoots?: CDPNode[];
  distributedNodes?: BackendNode[];
}

export interface BoxModel {
  content: Quad;
  padding: Quad;
  border: Quad;
  margin: Quad;
  width: number;
  height: number;
}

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

export type StyleSheetOrigin =
  | 'injected'
  | 'user-agent'
  | 'inspector'
  | 'regular';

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
  implicit?: boolean;
  text?: string;
  parsedOk?: boolean;
  disabled?: boolean;
}

export interface ShorthandEntry {
  name: string;
  value: string;
  important?: boolean;
}

export interface CSSStyle {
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
  paddingColor?: RGBA;
  borderColor?: RGBA;
  marginColor?: RGBA;
}

export interface Viewport {
  x: number;
  y: number;
  width: number;
  height: number;
  scale?: number;
}

export type CDPCommand<P, R> = { params: P; result: R };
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
    {
      x: number;
      y: number;
      includeUserAgentShadowDOM?: boolean;
      ignorePointerEventsNone?: boolean;
    },
    { backendNodeId: number; frameId: string; nodeId: number }
  >;
  'DOM.getBoxModel': CDPCommand<
    { nodeId?: number; backendNodeId?: number },
    { model: BoxModel }
  >;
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
    {
      highlightConfig: HighlightConfig;
      nodeId?: number;
      backendNodeId?: number;
      selector?: string;
    },
    EmptyResult
  >;
  'Overlay.hideHighlight': EmptyCommand;
  'Page.enable': EmptyCommand;
  'Page.disable': EmptyCommand;
  'Page.captureScreenshot': CDPCommand<
    | {
      format?: 'jpeg' | 'png' | 'webp';
      quality?: number;
      clip?: Viewport;
    }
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
  'DOM.documentUpdated': EmptyResult;
}

export interface CDPRequestMessage {
  id: number;
  method: string;
  params?: Record<string, unknown>;
  sessionId?: string;
}

export interface CDPErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

export interface CDPResponseMessage {
  id: number;
  result?: unknown;
  error?: CDPErrorObject;
  sessionId?: string;
}

export interface CDPEventMessage<
  E extends keyof CDPEventMap = keyof CDPEventMap,
> {
  method: E;
  params: CDPEventMap[E];
  sessionId?: string;
}

export class CDPProtocolError extends Error {
  readonly code: number;

  constructor(message: string, code = -32000) {
    super(message);
    this.name = 'CDPProtocolError';
    this.code = code;
  }
}

export const CDP_OVERLAY_ATTRIBUTE = 'data-lynx-cdp-overlay' as const;
export const CDP_INSPECTOR_STYLE_ATTRIBUTE =
  'data-lynx-cdp-stylesheet' as const;

export interface ContentViewport {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface LynxInspectorHook {
  reset(notify?: boolean): void;
}

export interface DOMNodeResolver {
  readonly lynxView: HTMLElement;
  readonly frameId: string;
  resolveNode(params: { nodeId?: number; backendNodeId?: number }): Node;
  resolveElement(params: { nodeId?: number; backendNodeId?: number }): Element;
  getNodeId(node: Node): number;
  getContentViewport(): ContentViewport;
  computeBoxModel(node: Node): BoxModel;
}

export interface OverlayController {
  hideHighlight(): EmptyResult;
  onDocumentUpdated(): void;
  dispose(): void;
}
