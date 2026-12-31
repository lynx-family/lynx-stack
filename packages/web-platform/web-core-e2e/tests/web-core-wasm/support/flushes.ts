// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The engine's own numbers for what a view draws, read from the flushes it sent
// (`engine-tap.ts` keeps them), and the elements the page made of them. A spec
// compares the two: a box or a line of text the browser puts somewhere else than
// the engine laid it out is seen, whatever the card's styles are.
//
// The flushes are decoded here with the package's own reader. The elements carry
// no ids of the engine's nodes, so `EngineTree.link` walks both trees side by
// side. It keeps the element of each node in `engineElements` of the page, for the
// functions a spec evaluates there.

import type { Locator } from '@playwright/test';

import {
  Kind,
  LAYOUT_FIXED,
  type UiOpVisitor,
  UiOpFlush,
} from '../../../../web-core-wasm/ts/ops.ts';
import { expect } from '../../../fixtures.js';

declare global {
  /** The element of each node of the view `EngineTree.link` was called for last. */
  // eslint-disable-next-line no-var
  var engineElements: Map<number, HTMLElement>;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Run {
  x: number;
  width: number;
  text: string;
  /** The inline element the run is in. */
  inline: number | null;
}

export interface Line {
  baseline: number;
  height: number;
  runs: Run[];
}

export interface EngineNode {
  id: number;
  kind: Kind;
  parent: number | null;
  children: number[];
  attributes: Map<string, string>;
  /** Against the padding box of the parent, or of the block a fixed one is in. */
  box: Rect;
  borderLeft: number;
  borderTop: number;
  paddingTop: number;
  fixed: boolean;
  /** The scrollable height, `NaN` for what does not scroll. */
  scrollHeight: number;
  /** The lines of a text whose runs the page places. */
  lines: Line[] | undefined;
  /** The characters of a text the browser sets, and how many of its line ends are breaks. */
  loose: { text: string; breaks: number } | undefined;
}

/** The tag of the element of each kind a card here has. */
const TAGS: Partial<Record<Kind, string>> = {
  [Kind.Box]: 'div',
  [Kind.Text]: 'div',
  [Kind.Inline]: 'span',
  [Kind.Picture]: 'img',
};

/** The step in which the browser lays out, in px. */
const LAYOUT_STEP = 1 / 64;

export class EngineTree {
  readonly nodes: Map<number, EngineNode> = new Map();
  root!: number;
  readonly #view: Locator;

  private constructor(view: Locator) {
    this.#view = view;
  }

  /** The tree after every flush the card of `view` has sent. */
  static async of(view: Locator): Promise<EngineTree> {
    const flushes = await view.evaluate((element) =>
      engineCards.findLast(({ view }) => view === element)!.received
        .filter(({ type }) => type === 'flush')
        .map(({ buffer }) => new Uint8Array(buffer as ArrayBuffer))
    );
    const tree = new EngineTree(view);
    for (const bytes of flushes) tree.#apply(new Uint8Array(bytes).buffer);
    return tree;
  }

  node(id: number): EngineNode {
    return this.nodes.get(id)!;
  }

  /** The node with an attribute of this value; a class among several is enough. */
  find(attribute: string, value: string): EngineNode {
    return [...this.nodes.values()].find(({ attributes }) =>
      attributes.get(attribute)?.split(' ').includes(value)
    )!;
  }

  /** The border box of a node against the page root. */
  absolute({ box, parent, fixed }: EngineNode): Rect {
    if (parent === null) return { ...box, x: 0, y: 0 };
    let around = this.node(parent);
    // The cards mark the one box they make the containing block of a fixed one.
    while (
      fixed && around.parent !== null
      && !around.attributes.get('class')?.split(' ').includes('fixed-block')
    ) around = this.node(around.parent);
    const { x, y } = this.absolute(around);
    return {
      ...box,
      x: x + around.borderLeft + box.x,
      y: y + around.borderTop + box.y,
    };
  }

  /** Finds the element of every node, in `engineElements` of the page. */
  async link(): Promise<void> {
    const children = [...this.nodes].map(([id, { children }]) =>
      [id, children] as const
    );
    await this.#view.evaluate((view, { root, children }) => {
      const nodes = new Map(children);
      /** What the page adds inside a node's element for itself. */
      const own = ['l-text', 'l-extent', 'l-break', 'l-hang'];
      const elements = globalThis.engineElements = new Map();
      const walk = (element: Element, id: number): void => {
        elements.set(id, element as HTMLElement);
        const inside = [...element.children].filter((child) =>
          !own.some((name) => child.hasAttribute(name))
        );
        const ids = nodes.get(id)!;
        if (inside.length !== ids.length) {
          throw new Error(
            `node ${id} has ${inside.length} elements and ${ids.length} children`,
          );
        }
        inside.forEach((child, at) => walk(child, ids[at]!));
      };
      walk(view.shadowRoot!.querySelector('[l-root]')!, root);
    }, { root: this.root, children });
  }

  /** That the browser draws each node with the tag of its kind and in its box. */
  async expectBoxes(): Promise<void> {
    await this.link();
    const drawn = await this.#view.evaluate((_, root) => {
      const { left, top } = engineElements.get(root)!.getBoundingClientRect();
      return [...engineElements].map(([id, element]) => {
        const rect = element.getBoundingClientRect();
        return {
          id,
          tag: element.localName,
          x: rect.left - left,
          y: rect.top - top,
          width: rect.width,
          height: rect.height,
        };
      });
    }, this.root);
    expect(drawn.length).toBeGreaterThan(10);
    const wrong = drawn.flatMap(({ id, tag, ...box }) => {
      const node = this.node(id);
      const laidOut = this.absolute(node);
      const same = tag === TAGS[node.kind]
        && (Object.keys(laidOut) as (keyof Rect)[]).every((side) =>
          Math.abs(box[side] - laidOut[side]) <= LAYOUT_STEP
        );
      return same ? [] : [{ id, tag, box, laidOut }];
    });
    expect(wrong).toEqual([]);
  }

  #detach(id: number): void {
    const node = this.node(id);
    if (node.parent !== null) {
      const { children } = this.node(node.parent);
      children.splice(children.indexOf(id), 1);
    }
    node.parent = null;
  }

  #apply(buffer: ArrayBuffer): void {
    const visitor: Partial<UiOpVisitor> = {
      create: (id, kind) => {
        this.nodes.set(id, {
          id,
          kind,
          parent: null,
          children: [],
          attributes: new Map(),
          box: { x: 0, y: 0, width: 0, height: 0 },
          borderLeft: 0,
          borderTop: 0,
          paddingTop: 0,
          fixed: false,
          scrollHeight: Number.NaN,
          lines: undefined,
          loose: undefined,
        });
      },
      insert: (parent, child, before) => {
        this.#detach(child);
        const { children } = this.node(parent);
        children.splice(
          before === null ? children.length : children.indexOf(before),
          0,
          child,
        );
        this.node(child).parent = parent;
      },
      remove: (_, child) => {
        this.#detach(child);
      },
      destroy: (id) => {
        this.#detach(id);
        this.nodes.delete(id);
      },
      setAttribute: (id, name, value) => {
        this.node(id).attributes.set(name, value);
      },
      removeAttribute: (id, name) => {
        this.node(id).attributes.delete(name);
      },
      setLayout: (
        id,
        x,
        y,
        width,
        height,
        paddingTop,
        _pr,
        _pb,
        _pl,
        borderTop,
        _br,
        _bb,
        borderLeft,
        flags,
        _sw,
        scrollHeight,
      ) => {
        Object.assign(this.node(id), {
          box: { x, y, width, height },
          borderLeft,
          borderTop,
          paddingTop,
          fixed: (flags & LAYOUT_FIXED) !== 0,
          scrollHeight,
        });
      },
      setText: (id, text) => {
        const lines: Line[] = [];
        while (text.nextLine()) {
          const { baseline, height } = text;
          const runs: Run[] = [];
          while (text.nextRun()) {
            const { x, width, text: characters, inline } = text;
            runs.push({ x, width, text: characters, inline });
          }
          lines.push({ baseline, height, runs });
        }
        Object.assign(this.node(id), { lines, loose: undefined });
      },
      setLooseText: (id, text, ends) => {
        const breaks = ends.filter((word, at) => at % 3 === 2 && word === 1);
        Object.assign(this.node(id), {
          lines: undefined,
          loose: { text, breaks: breaks.length },
        });
      },
      setRoot: (id) => {
        this.root = id;
      },
    };
    // The ops the tree has no place for do nothing.
    new UiOpFlush(buffer).visit(
      new Proxy(visitor, {
        get: (known, name) => Reflect.get(known, name) ?? (() => {}),
      }) as UiOpVisitor,
    );
  }
}
