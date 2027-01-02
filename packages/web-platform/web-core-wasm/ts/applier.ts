// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Applies UI-op flushes from the engine to real DOM: plain elements
// under a container, which is the open shadow root of a `LynxViewElement` in the
// product.
//
// A flush is applied whole and synchronously, in one task, so the browser
// never renders half of one: the same rule native Lynx's UI thread follows
// when it runs a batch of painting ops. The engine owns every decision
// (tree, kind of element, style, geometry, text lines), so the applier keeps
// only the maps it needs to address nodes by id and does no layout of its own.
// Geometry goes to inline style, over the base of `engine-layout.ts`. The
// width and height of the page root, the one element with `part="page"`, are
// `!important`: a page's own `::part(page)` rule of the view wins over a normal
// inline declaration.
//
// The ops come from our own engine, so a violation of the protocol is a
// bug, and it throws rather than being repaired; the view is then broken and
// the layer above tears it down.
//
// `NONE` in the place of a node is the view. Its children are the entries of
// the engine's top layer (overlays): they lie in one element as large as the
// view, after the page root, so an entry covers the view, is clipped to it and
// is laid out against it, wherever the card has it. The layer is no pointer
// target; its entries are.
//
// A listener names a node number, which need not be a platform node (an
// `inline-text` whose text is cut away), so a node's listened names are kept
// apart from its element and outlive its `Destroy`.
//
// The scrollable extent of a scroller comes from the engine: the browser's own
// would leave out the last child's end margin and the padding. One empty
// element carries it, the scroller's first child, so that nothing appended
// has to look for it.
//
// Text: each text host gets one layer element, kept as its first child so the
// host's engine children paint above the text, with one element a line: the run
// itself, or a row of several. A run's box is the engine's advance wide and its
// line's height tall, so a pointer, a selection and a test locator find the run
// where its glyphs are; its start and end are snapped to 1/64 px, and its left
// margin is the gap from the previous run's end. A loose text (`SetLooseText`)
// is the characters alone, without a layer: a text node, and after it an
// element and a text node a line end. An update writes what changed in the
// nodes at the same places. An inline element (`SetInline`) goes around its
// first stretch of runs, and a `span` that stands for the same node around a
// later one.

import {
  CONTAINED_ATTRIBUTE,
  ENGINE_ROOT_ATTRIBUTE,
  SCROLL_EXTENT_ATTRIBUTE,
  LINE_BREAK_ATTRIBUTE,
  LINE_HANG_ATTRIBUTE,
  LOOSE_TEXT_ATTRIBUTE,
  STRUT_HEIGHT,
  TEXT_HOST_ATTRIBUTE,
  TEXT_INLINE_ATTRIBUTE,
  TEXT_LAYER_ATTRIBUTE,
  TEXT_LINE_ATTRIBUTE,
  TEXT_RUN_ATTRIBUTE,
  TOP_LAYER_ATTRIBUTE,
} from './engine-layout.js';
import {
  FINISH_FIRST_SCREEN,
  Kind,
  LAYOUT_CONTAINED,
  LAYOUT_FIXED,
  LAYOUT_SCROLL_EXTENT,
  NONE,
  Opcode,
  type PictureRequest,
  type TextCursor,
  UiOpFlush,
  type UiOpVisitor,
} from './ops.js';

import { type ScrollOp, ScrollOpcode } from './scroll/ops.js';
import type {
  ExportedEffect,
  NodeAnimations,
} from './runtime/exported-animations.js';
import { lynxViewTag } from './shared/lynx-view-tag.js';
import {
  placeSticky,
  releaseSticky,
  stickyWrapperOf,
} from './scroll/sticky.js';

export { engineLayoutCss, engineLayoutSheet } from './engine-layout.js';

/** An op that names a node the applier does not hold, or contradicts the tree. */
export class UiOpProtocolError extends Error {
  override readonly name = 'UiOpProtocolError';
  readonly opcode: number;
  readonly id: number;

  constructor(opcode: number, id: number, message: string) {
    super(`${message} (opcode ${String(opcode)}, node ${String(id)})`);
    this.opcode = opcode;
    this.id = id;
  }
}

/** A flush whose sequence number is not the one after the last applied flush. */
export class UiOpSequenceError extends Error {
  override readonly name = 'UiOpSequenceError';
  readonly expected: number;
  readonly received: number;

  constructor(expected: number, received: number) {
    super(`expected flush ${String(expected)}, received ${String(received)}`);
    this.expected = expected;
    this.received = received;
  }
}

export interface UiOpFlushInfo {
  sequence: number;
  firstScreen: boolean;
}

export interface UiOpApplierOptions {
  /** Called when the engine starts or stops listening to `name` on node `id`, `NONE` for the whole view. */
  onListen?: (id: number, name: string, enabled: boolean) => void;
  /** Called after a whole flush has been applied. */
  onFlush?: (info: UiOpFlushInfo) => void;
  /** Scrolls the containers of the view (`scroll/driver.ts`); without it none is scrolled. */
  scroll?: ScrollSink;
  /** Called when node `id` gets an element (`Create`, with its kind) and when it loses it (`Destroy`). */
  onElement?: (id: number, kind?: Kind) => void;
  /** Called after an attribute of node `id`'s element was set or removed. */
  onAttribute?: (id: number, name: string) => void;
  /** The controls of the text fields. */
  fields?: FieldSink;
  /** Called with a parameter of a web view, a sound or a text field's control, `null` for one taken away. */
  onParameter?: (id: number, name: string, value: string | null) => void;
  /** Runs the animations the engine leaves to the browser (`runtime/exported-animations.ts`). */
  animations?: AnimationSink;
  /** Loads the pictures the engine asks for and draws them (`runtime/picture-loader.ts`); without it none is drawn. */
  pictures?: PictureOps;
}

/** What the animations of a flush are given to, with every other op of it applied. */
export interface AnimationSink {
  replace(animations: NodeAnimations): void;
  afterFlush(): void;
}

/** What the scroll ops of a flush are given to, where they stand in it. */
export interface ScrollSink {
  container(
    id: number,
    element: HTMLElement,
    axes: string,
    data: Uint32Array,
  ): void;
  command(command: Uint32Array): void;
  /** Node `id` has no element any more, or one that does not scroll. */
  removed(id: number): void;
  /** Called before `element` leaves its place in the document, or when it gets its first one. */
  moving(element: HTMLElement): void;
  /** Called with every other op of the flush applied but its animations. */
  afterFlush(): void;
}

/** What the picture ops of a flush are given to. */
export interface PictureOps {
  load(source: string, request: PictureRequest): void;
  forget(source: string): void;
  show(element: HTMLImageElement, source: string | null): void;
}

/** What the engine says to a text field's control (`docs/text-field.md`). */
export interface FieldSink {
  setValue(
    id: number,
    value: string,
    start: number,
    end: number,
    version: number,
    seen: number,
  ): void;
  setSelection(
    id: number,
    start: number,
    end: number,
    version: number,
    seen: number,
  ): void;
  setFocused(id: number, focused: boolean): void;
}

const TAGS: Readonly<Record<Kind, string>> = {
  [Kind.Box]: 'div',
  [Kind.Text]: 'div',
  [Kind.Inline]: 'span',
  [Kind.Picture]: 'img',
  [Kind.LineControl]: 'input',
  [Kind.AreaControl]: 'textarea',
  [Kind.Video]: 'video',
  [Kind.Frame]: lynxViewTag,
  [Kind.WebView]: 'iframe',
  [Kind.Audio]: 'audio',
};

const PX_CACHE: string[] = Array.from(
  { length: 2049 },
  (_, index) => `${String(index)}px`,
);

function px(value: number): string {
  return Number.isInteger(value) && value >= 0 && value <= 2048
    ? PX_CACHE[value]!
    : `${String(value)}px`;
}

const WIRE_ID = Symbol('wireId');

interface TaggedElement extends Element {
  [WIRE_ID]?: number;
}

/** What a node has of `SetLayout` besides its rectangle: three inline declarations and `CONTAINED_ATTRIBUTE`. */
const FIXED = 1;
const PADDING = 2;
const BORDER = 4;
const CONTAINED = 8;
const LINE_END = `[${LINE_BREAK_ATTRIBUTE}], [${LINE_HANG_ATTRIBUTE}]`;

/** Rewrites the size `element` has with the priority of its new place. */
function prioritizeSize(
  { style }: HTMLElement,
  priority: 'important' | '',
): void {
  for (const name of ['width', 'height']) {
    style.setProperty(name, style.getPropertyValue(name), priority);
  }
}

function snap(value: number): number {
  return Math.round(value * 64) / 64;
}

/** What `SetLooseText` put in `host`: a text, then a line end and a text by turns. */
function looseNodes(host: Element): ChildNode[] {
  const nodes: ChildNode[] = [];
  if (!host.hasAttribute(LOOSE_TEXT_ATTRIBUTE)) return nodes;
  let node = host.firstChild;
  if (
    node?.nodeType === 1
    && (node as Element).hasAttribute(SCROLL_EXTENT_ATTRIBUTE)
  ) {
    node = node.nextSibling;
  }
  for (; node !== null; node = node.nextSibling) {
    if (node.nodeType !== 3 && !(node as Element).matches(LINE_END)) break;
    nodes.push(node);
  }
  return nodes;
}

/** A stretch of runs of one inline element that is being filled. */
interface OpenInline {
  readonly id: number;
  readonly element: HTMLElement;
  readonly start: number;
}

class Tree implements UiOpVisitor {
  readonly #container: Element | ShadowRoot;
  readonly #document: Document;
  readonly #onListen:
    | ((id: number, name: string, enabled: boolean) => void)
    | undefined;
  readonly #onFlush: ((info: UiOpFlushInfo) => void) | undefined;
  readonly #onElement: ((id: number, kind?: Kind) => void) | undefined;
  readonly #onAttribute: ((id: number, name: string) => void) | undefined;
  readonly #onParameter:
    | ((id: number, name: string, value: string | null) => void)
    | undefined;
  readonly #pictures: PictureOps | undefined;
  readonly #fields: FieldSink | undefined;
  readonly #animations: AnimationSink | undefined;
  #animated: NodeAnimations[] = [];
  #nodes: (HTMLElement | undefined)[] = [];
  readonly #events = new Map<number, Set<string>>();
  readonly #inlineParents = new Map<number, number>();
  #textLayers: (HTMLElement | undefined)[] = [];
  #extents: (HTMLElement | undefined)[] = [];
  #written: (number | undefined)[] = [];
  #layouts: (Float32Array | undefined)[] = [];
  readonly #scroll: ScrollSink | undefined;
  #topLayer: HTMLElement | null = null;
  #root: HTMLElement | null = null;
  #next = 0;
  #finished = -1;

  constructor(
    container: Element | ShadowRoot,
    options: UiOpApplierOptions = {},
  ) {
    this.#container = container;
    this.#document = container.ownerDocument ?? document;
    this.#onListen = options.onListen;
    this.#onFlush = options.onFlush;
    this.#onElement = options.onElement;
    this.#onAttribute = options.onAttribute;
    this.#scroll = options.scroll;
    this.#onParameter = options.onParameter;
    this.#pictures = options.pictures;
    this.#fields = options.fields;
    this.#animations = options.animations;
  }

  apply(buffer: ArrayBuffer): void {
    const flush = new UiOpFlush(buffer);
    if (flush.sequence !== this.#next) {
      throw new UiOpSequenceError(this.#next, flush.sequence);
    }
    this.#finished = -1;
    this.#animated = [];
    flush.visit(this);
    if (this.#finished === -1) {
      throw new UiOpProtocolError(
        Opcode.Finish,
        flush.sequence,
        'flush ended without Finish',
      );
    }
    this.#scroll?.afterFlush();
    for (const animations of this.#animated) {
      this.#animations?.replace(animations);
    }
    this.#animations?.afterFlush();
    this.#next = (flush.sequence + 1) >>> 0;
    this.#onFlush?.({
      sequence: flush.sequence,
      firstScreen: (this.#finished & FINISH_FIRST_SCREEN) !== 0,
    });
  }

  elementOf(id: number): HTMLElement | undefined {
    return id === NONE ? undefined : this.#nodes[id];
  }

  idOf(target: Node): number | null {
    let found: number | null = null;
    for (
      let node: Node | null = target;
      node !== null;
      node = node.parentNode
    ) {
      if (node === this.#container) return found;
      if (node.nodeType === 1 && found === null) {
        const id = (node as TaggedElement)[WIRE_ID];
        if (id !== undefined) found = id;
      }
    }
    return null;
  }

  dispose(): void {
    this.#topLayer?.remove();
    this.#topLayer = null;
    this.#root?.remove();
    this.#root = null;
    this.#nodes.length = 0;
    this.#events.clear();
    this.#inlineParents.clear();
    this.#textLayers.length = 0;
    this.#extents.length = 0;
    this.#written.length = 0;
    this.#layouts.length = 0;
  }

  /** The nearest scroll container above `element` that scrolls by itself (`overflow: auto` or `scroll`). */
  scrollerAbove(element: Element): HTMLElement | null {
    for (
      let above = element.parentElement;
      above !== null;
      above = above.parentElement
    ) {
      const id = (above as TaggedElement)[WIRE_ID];
      if (id === undefined || this.#extents[id] === undefined) continue;
      const { overflowX, overflowY } = (above as HTMLElement).style;
      if (
        overflowX === 'scroll' || overflowY === 'scroll' || overflowX === 'auto'
        || overflowY === 'auto'
      ) return above as HTMLElement;
    }
    return null;
  }

  #node(opcode: number, id: number): HTMLElement {
    const element = id === NONE ? undefined : this.#nodes[id];
    if (element === undefined) {
      throw new UiOpProtocolError(opcode, id, 'unknown node');
    }
    return element;
  }

  /** The element the children of `id` are in, the layer above the page for `NONE`. */
  #parent(opcode: number, id: number): HTMLElement {
    if (id !== NONE) return this.#node(opcode, id);
    if (this.#topLayer === null) {
      this.#topLayer = this.#document.createElement('div');
      this.#topLayer.setAttribute(TOP_LAYER_ATTRIBUTE, '');
      this.#container.append(this.#topLayer);
    }
    return this.#topLayer;
  }

  create(id: number, kind: Kind): void {
    if (id === NONE || this.#nodes[id] !== undefined) {
      throw new UiOpProtocolError(Opcode.Create, id, 'node exists');
    }
    const element = this.#document.createElement(TAGS[kind]);
    if (kind === Kind.Text) element.setAttribute(TEXT_HOST_ATTRIBUTE, '');
    if (kind === Kind.Inline) element.setAttribute(TEXT_INLINE_ATTRIBUTE, '');
    // web-elements' empty `alt`: a picture has no text of its own to stand for it.
    if (kind === Kind.Picture) {
      element.setAttribute('alt', '');
      // The browser's drag of an image would end a press that moves with `pointercancel` and no `pointerup`.
      element.setAttribute('draggable', 'false');
    }
    this.#nodes[id] = element;
    (element as TaggedElement)[WIRE_ID] = id;
    this.#onElement?.(id, kind);
  }

  insert(parent: number, child: number, before: number | null): void {
    const parentElement = this.#parent(Opcode.Insert, parent);
    const childElement = stickyWrapperOf(this.#node(Opcode.Insert, child));
    const reference = before === null
      ? null
      : stickyWrapperOf(this.#node(Opcode.Insert, before));
    if (reference !== null && reference.parentNode !== parentElement) {
      throw new UiOpProtocolError(
        Opcode.Insert,
        before!,
        `node is not a child of ${String(parent)}`,
      );
    }
    if (
      childElement.parentNode === parentElement
      && childElement.nextSibling === reference
    ) {
      return;
    }
    this.#scroll?.moving(childElement);
    parentElement.insertBefore(childElement, reference);
  }

  remove(parent: number, child: number): void {
    const element = stickyWrapperOf(this.#node(Opcode.Remove, child));
    if (element.parentNode !== this.#parent(Opcode.Remove, parent)) {
      throw new UiOpProtocolError(
        Opcode.Remove,
        child,
        `node is not a child of ${String(parent)}`,
      );
    }
    this.#scroll?.moving(element);
    element.remove();
  }

  destroy(id: number): void {
    const element = this.#node(Opcode.Destroy, id);
    stickyWrapperOf(element).remove();
    this.#scroll?.removed(id);
    this.#nodes[id] = undefined;
    this.#inlineParents.delete(id);
    this.#textLayers[id] = undefined;
    this.#written[id] = undefined;
    this.#layouts[id] = undefined;
    this.#extents[id] = undefined;
    if (this.#root === element) this.#root = null;
    this.#onElement?.(id);
  }

  setAttribute(id: number, name: string, value: string): void {
    this.#node(Opcode.SetAttribute, id).setAttribute(name, value);
    this.#onAttribute?.(id, name);
  }

  removeAttribute(id: number, name: string): void {
    this.#node(Opcode.RemoveAttribute, id).removeAttribute(name);
    this.#onAttribute?.(id, name);
  }

  setStyle(id: number, property: string, value: string): void {
    this.#node(Opcode.SetStyle, id).style.setProperty(property, value);
  }

  removeStyle(id: number, property: string): void {
    this.#node(Opcode.RemoveStyle, id).style.removeProperty(property);
  }

  setLayout(
    id: number,
    x: number,
    y: number,
    width: number,
    height: number,
    paddingTop: number,
    paddingRight: number,
    paddingBottom: number,
    paddingLeft: number,
    borderTop: number,
    borderRight: number,
    borderBottom: number,
    borderLeft: number,
    flags: number,
    scrollWidth: number,
    scrollHeight: number,
  ): void {
    const element = this.#node(Opcode.SetLayout, id);
    const style = element.style;
    const fixed = (flags & LAYOUT_FIXED) !== 0;
    const before = this.#written[id] ?? 0;
    let extent = this.#extents[id];
    if ((flags & LAYOUT_SCROLL_EXTENT) !== 0) {
      if (extent === undefined) {
        extent = this.#document.createElement('div');
        extent.setAttribute(SCROLL_EXTENT_ATTRIBUTE, '');
        this.#extents[id] = extent;
        element.prepend(extent);
      }
      extent.style.cssText = `width:${px(scrollWidth)};height:${
        px(scrollHeight)
      }`;
    } else if (extent !== undefined) {
      extent.remove();
      this.#extents[id] = undefined;
      this.#scroll?.removed(id);
    }

    const hasPadding = paddingTop !== 0 || paddingRight !== 0
      || paddingBottom !== 0 || paddingLeft !== 0;
    const hasBorder = borderTop !== 0 || borderRight !== 0
      || borderBottom !== 0 || borderLeft !== 0;
    const contained = (flags & LAYOUT_CONTAINED) !== 0;
    let written = fixed ? FIXED : 0;
    if (hasPadding) written |= PADDING;
    if (hasBorder) written |= BORDER;
    if (contained) written |= CONTAINED;

    const prev = this.#layouts[id];
    // Fast path for newly created non-root boxes that have no inline styles yet:
    // write all geometry properties in a single CSSOM `cssText` mutation.
    if (
      prev === undefined && before === 0 && element !== this.#root
      && style.length === 0
    ) {
      let css = `left:${px(x)};top:${px(y)};width:${px(width)};height:${
        px(height)
      }`;
      if (fixed) css += ';position:fixed';
      if (hasPadding) {
        css += `;padding:${px(paddingTop)} ${px(paddingRight)} ${
          px(paddingBottom)
        } ${px(paddingLeft)}`;
      }
      if (hasBorder) {
        css += `;border-width:${px(borderTop)} ${px(borderRight)} ${
          px(borderBottom)
        } ${px(borderLeft)}`;
      }
      style.cssText = css;
    } else if (prev !== undefined) {
      const wasFixed = (before & FIXED) !== 0;
      if (fixed && !wasFixed) style.position = 'fixed';
      else if (wasFixed && !fixed) style.removeProperty('position');
      if (prev[0] !== x) style.left = px(x);
      if (prev[1] !== y) style.top = px(y);
      if (element === this.#root) {
        if (prev[2] !== width) {
          style.setProperty('width', px(width), 'important');
        }
        if (prev[3] !== height) {
          style.setProperty('height', px(height), 'important');
        }
      } else {
        if (prev[2] !== width) style.width = px(width);
        if (prev[3] !== height) style.height = px(height);
      }
      if (hasPadding) {
        if (
          (before & PADDING) === 0
          || prev[4] !== paddingTop || prev[5] !== paddingRight
          || prev[6] !== paddingBottom || prev[7] !== paddingLeft
        ) {
          style.padding = `${px(paddingTop)} ${px(paddingRight)} ${
            px(paddingBottom)
          } ${px(paddingLeft)}`;
        }
      } else if ((before & PADDING) !== 0) {
        style.removeProperty('padding');
      }
      if (hasBorder) {
        if (
          (before & BORDER) === 0
          || prev[8] !== borderTop || prev[9] !== borderRight
          || prev[10] !== borderBottom || prev[11] !== borderLeft
        ) {
          style.borderWidth = `${px(borderTop)} ${px(borderRight)} ${
            px(borderBottom)
          } ${px(borderLeft)}`;
        }
      } else if ((before & BORDER) !== 0) {
        style.removeProperty('border-width');
      }
    } else {
      const wasFixed = (before & FIXED) !== 0;
      if (fixed && !wasFixed) style.position = 'fixed';
      else if (wasFixed && !fixed) style.removeProperty('position');
      style.left = px(x);
      style.top = px(y);
      if (element === this.#root) {
        style.setProperty('width', px(width), 'important');
        style.setProperty('height', px(height), 'important');
      } else {
        style.width = px(width);
        style.height = px(height);
      }
      if (hasPadding) {
        style.padding = `${px(paddingTop)} ${px(paddingRight)} ${
          px(paddingBottom)
        } ${px(paddingLeft)}`;
      } else if ((before & PADDING) !== 0) {
        style.removeProperty('padding');
      }
      if (hasBorder) {
        style.borderWidth = `${px(borderTop)} ${px(borderRight)} ${
          px(borderBottom)
        } ${px(borderLeft)}`;
      } else if ((before & BORDER) !== 0) {
        style.removeProperty('border-width');
      }
    }
    let stored = prev;
    if (stored === undefined) {
      stored = new Float32Array(12);
      this.#layouts[id] = stored;
    }
    stored[0] = x;
    stored[1] = y;
    stored[2] = width;
    stored[3] = height;
    stored[4] = paddingTop;
    stored[5] = paddingRight;
    stored[6] = paddingBottom;
    stored[7] = paddingLeft;
    stored[8] = borderTop;
    stored[9] = borderRight;
    stored[10] = borderBottom;
    stored[11] = borderLeft;

    if (contained !== ((before & CONTAINED) !== 0)) {
      element.toggleAttribute(CONTAINED_ATTRIBUTE, contained);
    }
    if (written !== before) this.#written[id] = written;
  }

  scroll(op: ScrollOp): void {
    if (op.type === 'command') {
      this.#scroll?.command(op.command);
      return;
    }
    if (op.type === 'container') {
      const element = this.#node(ScrollOpcode.SetScrollContainer, op.id);
      this.#scroll?.container(op.id, element, op.axes, op.data);
      return;
    }
    const element = this.#node(ScrollOpcode.SetSticky, op.id);
    if (op.box === undefined || stickyWrapperOf(element) === element) {
      this.#scroll?.moving(element);
    }
    if (op.box === undefined) releaseSticky(element);
    else placeSticky(element, op.box);
  }

  setAnimations(id: number, effects: ExportedEffect[]): void {
    this.#node(Opcode.SetAnimations, id);
    this.#animated.push({ node: id, effects });
  }

  setInline(id: number, parent: number): void {
    this.#node(Opcode.SetInline, id);
    this.#node(Opcode.SetInline, parent);
    this.#inlineParents.set(id, parent);
  }

  setFieldValue(
    id: number,
    value: string,
    start: number,
    end: number,
    version: number,
    seen: number,
  ): void {
    this.#node(Opcode.SetFieldValue, id);
    this.#fields?.setValue(id, value, start, end, version, seen);
  }

  setFieldSelection(
    id: number,
    start: number,
    end: number,
    version: number,
    seen: number,
  ): void {
    this.#node(Opcode.SetFieldSelection, id);
    this.#fields?.setSelection(id, start, end, version, seen);
  }

  setFieldFocus(id: number, focused: boolean): void {
    this.#node(Opcode.SetFieldFocus, id);
    this.#fields?.setFocused(id, focused);
  }

  /** Inline element `innermost` and the ones around it, the outermost first. */
  #inlinesAround(innermost: number | null): number[] {
    const chain: number[] = [];
    for (let id = innermost; id !== null;) {
      const parent = this.#inlineParents.get(id);
      if (parent === undefined) break;
      chain.unshift(id);
      id = parent;
    }
    return chain;
  }

  setText(id: number, text: TextCursor): void {
    const host = this.#node(Opcode.SetText, id);
    if (host.hasAttribute(LOOSE_TEXT_ATTRIBUTE)) {
      for (const node of looseNodes(host)) node.remove();
      host.removeAttribute(LOOSE_TEXT_ATTRIBUTE);
    }
    let layer = this.#textLayers[id];
    if (text.lineCount === 0) {
      layer?.remove();
      this.#textLayers[id] = undefined;
      return;
    }
    const doc = this.#document;
    if (layer === undefined) {
      layer = doc.createElement('div');
      layer.setAttribute(TEXT_LAYER_ATTRIBUTE, '');
      this.#textLayers[id] = layer;
    }
    if (host.firstChild !== layer) host.prepend(layer);
    const lines: HTMLElement[] = [];
    const placed = new Set<number>();
    // The lines are items of one flex row, so each starts where the last ended.
    let row = 0;
    while (text.nextLine()) {
      const top = px(text.baseline - STRUT_HEIGHT);
      const lineHeight = text.height > 0
        ? Math.min(text.height, STRUT_HEIGHT)
        : null;
      const open: OpenInline[] = [];
      let line: HTMLElement | null = null;
      let first = 0;
      let pen = 0;
      const closeTo = (depth: number): void => {
        while (open.length > depth) {
          const { element, start } = open.pop()!;
          element.style.width = px(pen - start);
        }
      };
      while (text.nextRun()) {
        const run = doc.createElement('span');
        run.setAttribute(TEXT_RUN_ATTRIBUTE, '');
        const start = snap(text.x);
        const end = Math.max(start, snap(text.x + text.width));
        let style = `${text.style}; width: ${px(end - start)}`;
        if (lineHeight !== null) style += `; line-height: ${px(lineHeight)}`;
        run.textContent = text.text;
        if (text.runCount === 1 && text.inline === null) {
          run.style.cssText = `${style}; left: ${px(start - row)}; top: ${top}`;
          row += end - start;
          lines.push(run);
          continue;
        }
        if (line === null) {
          line = doc.createElement('div');
          line.setAttribute(TEXT_LINE_ATTRIBUTE, '');
          first = pen = start;
          lines.push(line);
        }
        const around = this.#inlinesAround(text.inline);
        let shared = 0;
        while (shared < open.length && open[shared]!.id === around[shared]) {
          shared += 1;
        }
        closeTo(shared);
        for (const inline of around.slice(shared)) {
          const own = !placed.has(inline);
          placed.add(inline);
          const element = own
            ? this.#node(Opcode.SetText, inline)
            : doc.createElement('span');
          if (own) {
            element.replaceChildren();
          } else {
            element.setAttribute(TEXT_INLINE_ATTRIBUTE, '');
            (element as TaggedElement)[WIRE_ID] = inline;
          }
          element.style.marginLeft = px(start - pen);
          pen = start;
          (open.at(-1)?.element ?? line).append(element);
          open.push({ id: inline, element, start });
        }
        if (lineHeight !== null && open.length > 0 && text.contentHeight > 0) {
          style += `; margin-block: ${
            px((text.contentHeight - lineHeight) / 2)
          }`;
        }
        run.style.cssText = `${style}; margin-left: ${px(start - pen)}`;
        pen = end;
        (open.at(-1)?.element ?? line).append(run);
      }
      closeTo(0);
      if (line !== null) {
        line.style.cssText = `left: ${px(first - row)}; top: ${top}; width: ${
          px(pen - first)
        }`;
        row += pen - first;
      }
    }
    layer.replaceChildren(...lines);
  }

  setLooseText(id: number, text: string, ends: Uint32Array): void {
    const host = this.#node(Opcode.SetLooseText, id);
    const layer = this.#textLayers[id];
    if (ends.length === 0 && layer === undefined) {
      const first = host.firstChild;
      if (first === null) {
        host.setAttribute(LOOSE_TEXT_ATTRIBUTE, '');
        host.appendChild(this.#document.createTextNode(text));
        return;
      }
      if (
        first.nodeType === 3
        && first.nextSibling === null
        && host.hasAttribute(LOOSE_TEXT_ATTRIBUTE)
      ) {
        if (first.nodeValue !== text) first.nodeValue = text;
        return;
      }
    }
    if (layer !== undefined) {
      layer.remove();
      this.#textLayers[id] = undefined;
    }
    const nodes = looseNodes(host);
    const count = 1 + (ends.length / 3) * 2;
    for (const extra of nodes.splice(count)) extra.remove();
    if (nodes.length < count) {
      const doc = this.#document;
      const next = nodes.length === 0
        ? host.firstChild
        : nodes.at(-1)!.nextSibling;
      const added = doc.createDocumentFragment();
      for (let at = nodes.length; at < count; at += 1) {
        const node = at % 2 === 0
          ? doc.createTextNode('')
          : doc.createElement('span');
        added.append(node);
        nodes.push(node);
      }
      host.insertBefore(added, next);
    }
    host.setAttribute(LOOSE_TEXT_ATTRIBUTE, '');
    const write = (node: ChildNode, characters: string): void => {
      if (node.textContent !== characters) node.textContent = characters;
    };
    let start = 0;
    for (let end = 0; end < ends.length; end += 3) {
      const at = ends[end]!;
      const held = at + ends[end + 1]!;
      const element = nodes[(end / 3) * 2 + 1] as HTMLElement;
      write(nodes[(end / 3) * 2]!, text.slice(start, at));
      write(element, text.slice(at, held));
      element.toggleAttribute(LINE_BREAK_ATTRIBUTE, ends[end + 2] !== 0);
      element.toggleAttribute(LINE_HANG_ATTRIBUTE, ends[end + 2] === 0);
      start = held;
    }
    write(nodes.at(-1)!, start === 0 ? text : text.slice(start));
  }

  loadPicture(source: string, request: PictureRequest): void {
    this.#pictures?.load(source, request);
  }

  forgetPicture(source: string): void {
    this.#pictures?.forget(source);
  }

  setPicture(id: number, source: string | null): void {
    this.#pictures?.show(
      this.#node(Opcode.SetPicture, id) as HTMLImageElement,
      source,
    );
  }

  setParameter(id: number, name: string, value: string | null): void {
    this.#node(Opcode.SetParameter, id);
    this.#onParameter?.(id, name, value);
  }

  enableEvent(id: number, name: string): void {
    let names = this.#events.get(id);
    if (names === undefined) {
      names = new Set();
      this.#events.set(id, names);
    }
    if (names.has(name)) return;
    names.add(name);
    this.#onListen?.(id, name, true);
  }

  disableEvent(id: number, name: string): void {
    if (this.#events.get(id)?.delete(name) !== true) return;
    this.#onListen?.(id, name, false);
  }

  eventsOf(id: number): ReadonlySet<string> {
    return this.#events.get(id) ?? new Set();
  }

  setRoot(id: number): void {
    const element = this.#node(Opcode.SetRoot, id);
    if (this.#root !== null && this.#root !== element) {
      this.#root.removeAttribute(ENGINE_ROOT_ATTRIBUTE);
      this.#root.removeAttribute('part');
      prioritizeSize(this.#root, '');
      this.#root.remove();
    }
    element.setAttribute(ENGINE_ROOT_ATTRIBUTE, '');
    element.setAttribute('part', 'page');
    prioritizeSize(element, 'important');
    this.#root = element;
    this.#container.insertBefore(element, this.#topLayer);
  }

  finish(flags: number): void {
    this.#finished = flags;
  }
}

/**
 * Applies the UI-op flushes of one page to a container: a `LynxViewElement`'s
 * open shadow root in the product. Adopt `engineLayoutSheet()` into the
 * container's root before the first flush.
 */
export class UiOpApplier {
  readonly #tree: Tree;

  constructor(
    container: Element | ShadowRoot,
    options: UiOpApplierOptions = {},
  ) {
    this.#tree = new Tree(container, options);
  }

  /** Applies one whole flush, synchronously. */
  apply(buffer: ArrayBuffer): void {
    this.#tree.apply(buffer);
  }

  elementOf(id: number): HTMLElement | undefined {
    return this.#tree.elementOf(id);
  }

  /**
   * The nearest engine node at or above a DOM node, for a text run the
   * innermost inline element it is in or the text. `null` outside the engine's
   * tree.
   */
  idOf(target: Node): number | null {
    return this.#tree.idOf(target);
  }

  scrollerAbove(element: Element): HTMLElement | null {
    return this.#tree.scrollerAbove(element);
  }

  /** The event names the engine listens to on node `id`. */
  eventsOf(id: number): ReadonlySet<string> {
    return this.#tree.eventsOf(id);
  }

  /**
   * Forgets every node and takes the page root out of the container; the
   * rest of the container is left as it is.
   */
  dispose(): void {
    this.#tree.dispose();
  }
}
