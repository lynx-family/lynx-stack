// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/**
 * 8-element array of [x1, y1, x2, y2, x3, y3, x4, y4] points in clockwise
 * order (top-left, top-right, bottom-right, bottom-left) in CSS viewport pixels.
 */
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

/**
 * RGBA color descriptor used by CDP Overlay commands.
 */
export interface RGBA {
  /** Red component in [0..255]. */
  r: number;
  /** Green component in [0..255]. */
  g: number;
  /** Blue component in [0..255]. */
  b: number;
  /** Alpha component in [0..1] (default: 1). */
  a?: number;
}

/**
 * Lightweight node reference used for slot distributed nodes.
 */
export interface BackendNode {
  /** `Node`'s `nodeType`. */
  nodeType: number;
  /** `Node`'s `nodeName`. */
  nodeName: string;
  /** Stable backend node identifier within the session. */
  backendNodeId: number;
}

/**
 * Shadow root type in CDP `DOM.Node`.
 */
export type ShadowRootType = 'user-agent' | 'open' | 'closed';

/**
 * CDP `DOM.Node` representation.
 */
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

/**
 * Box model rectangles for a DOM node.
 */
export interface BoxModel {
  content: Quad;
  padding: Quad;
  border: Quad;
  margin: Quad;
  width: number;
  height: number;
}

/**
 * Parameters for `DOM.getDocument`.
 */
export interface GetDocumentParams {
  /**
   * Maximum subtree depth. Defaults to `1`. Use `-1` for the entire subtree.
   */
  depth?: number;
  /**
   * Whether shadow roots should be traversed when returning the subtree.
   *
   * @defaultValue false
   */
  pierce?: boolean;
}

/**
 * Result of `DOM.getDocument`.
 */
export interface GetDocumentResult {
  root: CDPNode;
}

/**
 * Parameters for `DOM.getNodeForLocation`.
 */
export interface GetNodeForLocationParams {
  /** X coordinate in CSS viewport pixels. */
  x: number;
  /** Y coordinate in CSS viewport pixels. */
  y: number;
  /** Whether to drill into open component shadow DOM internals. */
  includeUserAgentShadowDOM?: boolean;
  /** Whether to ignore `pointer-events: none` on elements. */
  ignorePointerEventsNone?: boolean;
}

/**
 * Result of `DOM.getNodeForLocation`.
 */
export interface GetNodeForLocationResult {
  backendNodeId: number;
  frameId: string;
  nodeId?: number;
}

/**
 * Parameters for `DOM.getBoxModel`.
 */
export interface GetBoxModelParams {
  nodeId?: number;
  backendNodeId?: number;
  objectId?: string;
}

/**
 * Result of `DOM.getBoxModel`.
 */
export interface GetBoxModelResult {
  model: BoxModel;
}

/**
 * 0-based line/column range within a stylesheet or inline style string.
 */
export interface SourceRange {
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
}

/**
 * Computed CSS property entry returned by `CSS.getComputedStyleForNode`.
 */
export interface CSSComputedStyleProperty {
  name: string;
  value: string;
}

/**
 * Parameters for `CSS.getComputedStyleForNode`.
 */
export interface GetComputedStyleForNodeParams {
  nodeId: number;
}

/**
 * Result of `CSS.getComputedStyleForNode`.
 */
export interface GetComputedStyleForNodeResult {
  computedStyle: CSSComputedStyleProperty[];
}

/**
 * Stylesheet origin type in CDP.
 */
export type StyleSheetOrigin =
  | 'injected'
  | 'user-agent'
  | 'inspector'
  | 'regular';

/**
 * Single selector value inside a `SelectorList`.
 */
export interface SelectorValue {
  text: string;
  range?: SourceRange;
}

/**
 * Selector list of a CSS rule.
 */
export interface SelectorList {
  selectors: SelectorValue[];
  text: string;
}

/**
 * Single CSS declaration inside a `CSSStyle`.
 */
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

/**
 * Shorthand entry inside a `CSSStyle`.
 */
export interface ShorthandEntry {
  name: string;
  value: string;
  important?: boolean;
}

/**
 * CDP `CSS.CSSStyle` declaration block representation.
 */
export interface CSSStyle {
  styleSheetId?: string;
  cssProperties: CSSProperty[];
  shorthandEntries: ShorthandEntry[];
  cssText?: string;
  range?: SourceRange;
}

/**
 * CDP `CSS.CSSRule` representation.
 */
export interface CSSRule {
  styleSheetId?: string;
  selectorList: SelectorList;
  origin: StyleSheetOrigin;
  style: CSSStyle;
}

/**
 * Rule match entry in `CSS.getMatchedStylesForNode`.
 */
export interface RuleMatch {
  rule: CSSRule;
  matchingSelectors: number[];
}

/**
 * Pseudo-element rule matches for a node.
 */
export interface PseudoElementMatches {
  pseudoType: string;
  pseudoIdentifier?: string;
  matches: RuleMatch[];
}

/**
 * Ancestor inherited style entry in `CSS.getMatchedStylesForNode`.
 */
export interface InheritedStyleEntry {
  inlineStyle?: CSSStyle;
  matchedCSSRules: RuleMatch[];
}

/**
 * Parameters for `CSS.getMatchedStylesForNode`.
 */
export interface GetMatchedStylesForNodeParams {
  nodeId: number;
}

/**
 * Result of `CSS.getMatchedStylesForNode`.
 */
export interface GetMatchedStylesForNodeResult {
  inlineStyle?: CSSStyle;
  attributesStyle?: CSSStyle;
  matchedCSSRules?: RuleMatch[];
  pseudoElements?: PseudoElementMatches[];
  inherited?: InheritedStyleEntry[];
}

/**
 * Parameters for `CSS.createStyleSheet`.
 */
export interface CreateStyleSheetParams {
  frameId?: string;
}

/**
 * Result of `CSS.createStyleSheet`.
 */
export interface CreateStyleSheetResult {
  styleSheetId: string;
}

/**
 * Parameters for `CSS.setStyleSheetText`.
 */
export interface SetStyleSheetTextParams {
  styleSheetId: string;
  text: string;
}

/**
 * Result of `CSS.setStyleSheetText`.
 */
export interface SetStyleSheetTextResult {
  sourceMapURL?: string;
}

/**
 * Single style declaration edit in `CSS.setStyleTexts`.
 */
export interface StyleDeclarationEdit {
  styleSheetId: string;
  range: SourceRange;
  text: string;
}

/**
 * Parameters for `CSS.setStyleTexts`.
 */
export interface SetStyleTextsParams {
  edits: StyleDeclarationEdit[];
}

/**
 * Result of `CSS.setStyleTexts`.
 */
export interface SetStyleTextsResult {
  styles: CSSStyle[];
}

/**
 * Configuration data for highlighting a DOM node.
 */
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

/**
 * Parameters for `Overlay.highlightNode`.
 */
export interface HighlightNodeParams {
  highlightConfig: HighlightConfig;
  nodeId?: number;
  backendNodeId?: number;
  objectId?: string;
  selector?: string;
}

/**
 * Clipping viewport for `Page.captureScreenshot`.
 */
export interface Viewport {
  x: number;
  y: number;
  width: number;
  height: number;
  /**
   * Page scale factor.
   *
   * @defaultValue 1
   */
  scale?: number;
}

/**
 * Parameters for `Page.captureScreenshot`.
 */
export interface CaptureScreenshotParams {
  /**
   * Image compression format.
   *
   * @defaultValue 'png'
   */
  format?: 'jpeg' | 'png' | 'webp';
  /**
   * Compression quality from range `[0..100]` (jpeg and webp only).
   */
  quality?: number;
  /**
   * Capture the screenshot of a given region only.
   */
  clip?: Viewport;
  fromSurface?: boolean;
  captureBeyondViewport?: boolean;
  optimizeForSpeed?: boolean;
}

/**
 * Result of `Page.captureScreenshot`.
 */
export interface CaptureScreenshotResult {
  /** Base64-encoded image data. */
  data: string;
}

/**
 * Map of all supported CDP commands to their parameter and result types.
 */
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

/**
 * Map of all supported CDP events to their payload types.
 */
export interface CDPEventMap {
  'DOM.documentUpdated': Record<string, never>;
}

/**
 * JSON-RPC CDP request envelope.
 */
export interface CDPRequestMessage {
  id: number;
  method: string;
  params?: Record<string, unknown>;
  sessionId?: string;
}

/**
 * JSON-RPC CDP error payload.
 */
export interface CDPErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

/**
 * JSON-RPC CDP response envelope.
 */
export interface CDPResponseMessage {
  id: number;
  result?: unknown;
  error?: CDPErrorObject;
  sessionId?: string;
}

/**
 * JSON-RPC CDP event notification envelope.
 */
export interface CDPEventMessage<
  E extends keyof CDPEventMap = keyof CDPEventMap,
> {
  method: E;
  params: CDPEventMap[E];
  sessionId?: string;
}

/**
 * Error thrown by CDP domain handlers with standard JSON-RPC error codes.
 */
export class CDPProtocolError extends Error {
  readonly code: number;

  constructor(message: string, code = -32000) {
    super(message);
    this.name = 'CDPProtocolError';
    this.code = code;
  }
}

/**
 * Attribute placed on the CDP SVG highlight overlay container so DOM traversal
 * and `getNodeForLocation` always ignore it.
 */
export const CDP_OVERLAY_ATTRIBUTE = 'data-lynx-cdp-overlay' as const;

/**
 * Attribute placed on inspector `<style>` elements created by `CSS.createStyleSheet`.
 */
export const CDP_INSPECTOR_STYLE_ATTRIBUTE =
  'data-lynx-cdp-stylesheet' as const;

/**
 * Shared interface exposed by `DOMDomain` to sibling domains (`CSS`, `Overlay`).
 */
export interface DOMNodeResolver {
  readonly lynxView: HTMLElement;
  readonly frameId: string;
  resolveNode(params: { nodeId?: number; backendNodeId?: number }): Node;
  resolveElement(params: { nodeId?: number; backendNodeId?: number }): Element;
  getBackendNodeId(node: Node): number;
  computeBoxModel(node: Node): BoxModel;
}

/**
 * Shared interface exposed by `OverlayDomain` so `DOM.disable` and reload
 * teardown can clear highlights cleanly.
 */
export interface OverlayController {
  hideHighlight(): Record<string, never>;
  onDocumentUpdated(): void;
  dispose(): void;
}
