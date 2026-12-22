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

export interface GetDocumentParams {
  depth?: number;
  pierce?: boolean;
}

export interface GetDocumentResult {
  root: CDPNode;
}

export interface GetNodeForLocationParams {
  x: number;
  y: number;
  includeUserAgentShadowDOM?: boolean;
  ignorePointerEventsNone?: boolean;
}

export interface GetNodeForLocationResult {
  backendNodeId: number;
  frameId: string;
  nodeId?: number;
}

export interface GetBoxModelParams {
  nodeId?: number;
  backendNodeId?: number;
  objectId?: string;
}

export interface GetBoxModelResult {
  model: BoxModel;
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

export interface GetComputedStyleForNodeParams {
  nodeId: number;
}

export interface GetComputedStyleForNodeResult {
  computedStyle: CSSComputedStyleProperty[];
}

export type StyleSheetOrigin =
  | 'injected'
  | 'user-agent'
  | 'inspector'
  | 'regular';

export interface SelectorValue {
  text: string;
  range?: SourceRange;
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
  range?: SourceRange;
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
  range?: SourceRange;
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

export interface PseudoElementMatches {
  pseudoType: string;
  pseudoIdentifier?: string;
  matches: RuleMatch[];
}

export interface InheritedStyleEntry {
  inlineStyle?: CSSStyle;
  matchedCSSRules: RuleMatch[];
}

export interface GetMatchedStylesForNodeParams {
  nodeId: number;
}

export interface GetMatchedStylesForNodeResult {
  inlineStyle?: CSSStyle;
  attributesStyle?: CSSStyle;
  matchedCSSRules?: RuleMatch[];
  pseudoElements?: PseudoElementMatches[];
  inherited?: InheritedStyleEntry[];
}

export interface CreateStyleSheetParams {
  frameId?: string;
}

export interface CreateStyleSheetResult {
  styleSheetId: string;
}

export interface SetStyleSheetTextParams {
  styleSheetId: string;
  text: string;
}

export interface SetStyleSheetTextResult {
  sourceMapURL?: string;
}

export interface StyleDeclarationEdit {
  styleSheetId: string;
  range: SourceRange;
  text: string;
}

export interface SetStyleTextsParams {
  edits: StyleDeclarationEdit[];
}

export interface SetStyleTextsResult {
  styles: CSSStyle[];
}

export interface HighlightConfig {
  showInfo?: boolean;
  showStyles?: boolean;
  showRulers?: boolean;
  showExtensionLines?: boolean;
  contentColor?: RGBA;
  paddingColor?: RGBA;
  borderColor?: RGBA;
  marginColor?: RGBA;
  eventTargetColor?: RGBA;
  shapeColor?: RGBA;
  shapeMarginColor?: RGBA;
  cssGridColor?: RGBA;
}

export interface HighlightNodeParams {
  highlightConfig: HighlightConfig;
  nodeId?: number;
  backendNodeId?: number;
  objectId?: string;
  selector?: string;
}

export interface Viewport {
  x: number;
  y: number;
  width: number;
  height: number;
  scale?: number;
}

export interface CaptureScreenshotParams {
  format?: 'jpeg' | 'png' | 'webp';
  quality?: number;
  clip?: Viewport;
  fromSurface?: boolean;
  captureBeyondViewport?: boolean;
  optimizeForSpeed?: boolean;
}

export interface CaptureScreenshotResult {
  data: string;
}

export interface CDPMethodMap {
  'DOM.enable': {
    params: Record<string, unknown> | undefined;
    result: Record<string, never>;
  };
  'DOM.disable': {
    params: Record<string, unknown> | undefined;
    result: Record<string, never>;
  };
  'DOM.getDocument': {
    params: GetDocumentParams | undefined;
    result: GetDocumentResult;
  };
  'DOM.getNodeForLocation': {
    params: GetNodeForLocationParams;
    result: GetNodeForLocationResult;
  };
  'DOM.getBoxModel': {
    params: GetBoxModelParams;
    result: GetBoxModelResult;
  };
  'CSS.enable': {
    params: Record<string, unknown> | undefined;
    result: Record<string, never>;
  };
  'CSS.disable': {
    params: Record<string, unknown> | undefined;
    result: Record<string, never>;
  };
  'CSS.getComputedStyleForNode': {
    params: GetComputedStyleForNodeParams;
    result: GetComputedStyleForNodeResult;
  };
  'CSS.getMatchedStylesForNode': {
    params: GetMatchedStylesForNodeParams;
    result: GetMatchedStylesForNodeResult;
  };
  'CSS.createStyleSheet': {
    params: CreateStyleSheetParams | undefined;
    result: CreateStyleSheetResult;
  };
  'CSS.setStyleSheetText': {
    params: SetStyleSheetTextParams;
    result: SetStyleSheetTextResult;
  };
  'CSS.setStyleTexts': {
    params: SetStyleTextsParams;
    result: SetStyleTextsResult;
  };
  'Overlay.enable': {
    params: Record<string, unknown> | undefined;
    result: Record<string, never>;
  };
  'Overlay.disable': {
    params: Record<string, unknown> | undefined;
    result: Record<string, never>;
  };
  'Overlay.highlightNode': {
    params: HighlightNodeParams;
    result: Record<string, never>;
  };
  'Overlay.hideHighlight': {
    params: Record<string, unknown> | undefined;
    result: Record<string, never>;
  };
  'Page.enable': {
    params: Record<string, unknown> | undefined;
    result: Record<string, never>;
  };
  'Page.disable': {
    params: Record<string, unknown> | undefined;
    result: Record<string, never>;
  };
  'Page.captureScreenshot': {
    params: CaptureScreenshotParams | undefined;
    result: CaptureScreenshotResult;
  };
}

export interface CDPEventMap {
  'DOM.documentUpdated': Record<string, never>;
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

export interface DOMNodeResolver {
  readonly lynxView: HTMLElement;
  readonly frameId: string;
  resolveNode(params: { nodeId?: number; backendNodeId?: number }): Node;
  resolveElement(params: { nodeId?: number; backendNodeId?: number }): Element;
  getBackendNodeId(node: Node): number;
  computeBoxModel(node: Node): BoxModel;
}

export interface OverlayController {
  hideHighlight(): Record<string, never>;
  onDocumentUpdated(): void;
  dispose(): void;
}
