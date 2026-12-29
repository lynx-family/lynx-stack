// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What the inspector's domains on the page (`ts/cdp/`) ask of the card's engine,
// answered in the engine's Worker (`ts/engine-worker/inspector.ts`). Types
// alone.
//
// Each method of the protocol is at most one of these calls, whatever it reads:
// a call runs without a break between two entries of the card, so its answer is
// of one moment, also that of an edit, which has the state after it. The
// answers are the engine's own lists and numbers. The objects of the protocol,
// its node ids and its sheet ids are made on the page, so a session leaves only
// its style sheets in the Worker. Here a node is the engine's number of it and a
// sheet the engine's number of an inspector sheet.

/** Zero-based lines and columns, in UTF-16 units. */
export interface SourceRange {
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
}

/** A node of the card's tree as the engine has it. */
export interface InspectedNode {
  node: number;
  /** The DOM's `nodeType`; a document fragment is a shadow root. */
  type: number;
  /** The tag, empty for what is no element. */
  name: string;
  /** The text of a text node, empty for any other. */
  text: string;
  /** Each name followed by its value. */
  attributes: string[];
  childCount: number;
  /** Absent below the depth asked for. */
  children?: InspectedNode[];
  /** Present on a host when the call pierces. */
  shadowRoot?: InspectedNode;
}

export interface InspectedBox {
  /** The engine's `boxModel`, or why the node has none. */
  numbers: Float64Array | string;
  /** The wire id of the element that draws it. */
  wire: number | undefined;
  name: string;
  /** Whether the node is in the card's document. */
  connected: boolean;
}

export interface InspectedStyles {
  /** The text of the inline style as the card or an edit gave it. */
  inline: string;
  /** The engine's `matchedStyles` (`matched-styles.ts`), nothing for what it does not style. */
  matched: string[] | undefined;
}

/** An edit of an element's inline style, or of a sheet an inspector created. */
export interface StyleEdit {
  target: { node: number } | { sheet: number };
  range: SourceRange;
  text: string;
}

/** The state right after one edit: the styles of the element, or the engine's declarations of the edited rule, nothing where there is no rule. */
export interface EditedStyle {
  element?: InspectedStyles;
  rule?: string[] | undefined;
}

export interface InspectorCalls {
  /** The page element with the tree under it, as many levels as `depth` says, or all for a negative one. */
  tree(depth: number, pierce: boolean): InspectedNode;
  /** The node of the first of `wires` that has one, or the outermost host whose shadow tree it is in, unless `inShadow`. */
  locate(wires: number[], inShadow: boolean): number | undefined;
  box(node: number): InspectedBox;
  /** The engine's `getComputedStyleMap` of every property. */
  computedStyle(node: number): string;
  styles(node: number): InspectedStyles;
  /** Mounts an empty sheet after the card's own. */
  createSheet(): number;
  setSheetText(sheet: number, text: string): void;
  removeSheets(sheets: number[]): void;
  /** Makes the edits in order, or none when one is refused. The range of an edit is in the text the edits before it leave. */
  editStyles(edits: StyleEdit[]): EditedStyle[];
}

/** What a call answers, or the protocol's error it is refused with. */
export type InspectorAnswer<T> = { value: T } | {
  refused: { message: string; code: number };
};
