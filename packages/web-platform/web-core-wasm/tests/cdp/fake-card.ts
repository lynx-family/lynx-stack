// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// A card without an engine: a tree of plain objects behind the exports of the
// engine that `ts/engine-worker/inspector.ts` calls, and a `LynxViewElement` that
// is an event target with a place on the page. The inspector's half next to the
// engine is the real one, and what it is asked and answers is cloned as a
// message would, a task later. A session against the real engine and view is in
// `web-core-e2e/tests/web-core-wasm/inspector.spec.ts`.

import type { InspectableView } from '../../ts/cdp/view.ts';
import type { InspectorHost } from '../../ts/engine-realm/card-host.ts';
import { Inspector } from '../../ts/engine-worker/inspector.ts';
import type { InspectedCard } from '../../ts/shared/inspected-card.ts';

export interface FakeNode {
  tag?: string;
  text?: string;
  attributes?: Record<string, string>;
  children?: FakeNode[];
  shadow?: FakeNode[];
  /** What the engine's `boxModel` answers. */
  box?: number[];
  /** Where the page draws it. */
  drawn?: { left: number; top: number; right: number; bottom: number };
  matched?: string[];
}

interface Entry {
  node: FakeNode;
  type: number;
  parent?: number;
  host?: number;
  children: number[];
  shadow?: number;
}

const record = (fields: string[]): string =>
  fields.map((field) => `${String(field.length)}:${field}`).join('');

/** Node numbers start here, so a test tells one from an id of a session. */
const FIRST = 1000;

export class FakeCard implements InspectedCard {
  readonly #entries: Entry[] = [];
  readonly #numbers = new Map<FakeNode, number>();
  /** Each edit as it came, by name. */
  readonly edits: unknown[][] = [];
  readonly #sheets: string[] = [];
  readonly #inspector = new Inspector();
  /** The calls of the session, by name. */
  readonly asked: string[] = [];
  /** How often an edit was flushed. */
  flushes = 0;

  constructor(page: FakeNode) {
    const document = this.#add({}, 9, {});
    this.#entries[0]!.children.push(this.#element(page, { parent: document }));
  }

  #add(
    node: FakeNode,
    type: number,
    place: { parent?: number; host?: number },
  ): number {
    const number = FIRST + this.#entries.length;
    this.#entries.push({ node, type, children: [], ...place });
    this.#numbers.set(node, number);
    return number;
  }

  #element(node: FakeNode, place: { parent: number }): number {
    const number = this.#add(node, node.text === undefined ? 1 : 3, place);
    const entry = this.#entry(number);
    const fill = (children: FakeNode[] | undefined, parent: number): number[] =>
      (children ?? []).map((child) => this.#element(child, { parent }));
    entry.children.push(...fill(node.children, number));
    if (node.shadow !== undefined) {
      entry.shadow = this.#add({}, 11, { host: number });
      this.#entry(entry.shadow).children.push(
        ...fill(node.shadow, entry.shadow),
      );
    }
    return number;
  }

  #entry(number: number): Entry {
    const entry = this.#entries[number - FIRST];
    if (entry === undefined) throw new Error('received a stale node id');
    return entry;
  }

  /** Takes `node` out of the engine, which then has nothing for its number. */
  drop(node: FakeNode): void {
    delete this.#entries[this.#numbers.get(node)! - FIRST];
  }

  readonly ask: InspectedCard['ask'] = async (call, ...args) => {
    this.asked.push(call);
    const given = structuredClone(args);
    await new Promise((resolve) => setTimeout(resolve));
    const host = {
      engine: this.#engine,
      flush: () => {
        this.flushes += 1;
      },
    };
    return structuredClone(
      this.#inspector.answer(host, call, given),
    ) as Awaited<ReturnType<InspectedCard['ask']>> as never;
  };

  readonly #engine: InspectorHost['engine'] = {
    attributeNames: (node) =>
      record(Object.keys(this.#entry(node).node.attributes ?? {})),
    boxModel: (node) => {
      const { box } = this.#entry(node).node;
      if (box === undefined) throw new Error('Could not compute box model.');
      return Float64Array.from(box);
    },
    childNodeIds: (node) => Float64Array.from(this.#entry(node).children),
    createPage: () => FIRST + 1,
    getAttribute: (node, name) => this.#entry(node).node.attributes?.[name],
    getComputedStyleMap: () => record(['color', 'red', '--a:b', '1:2']),
    /** The declarations between the braces of a sheet of plain rules. */
    inspectorSheetRule: (sheet, index) => {
      const block = [...this.#sheets[sheet]!.matchAll(/\{([^}]*)\}/g)][index];
      if (block === undefined) return undefined;
      const declarations = block[1]!.split(';').filter((text) => text.trim());
      return [
        String(declarations.length),
        ...declarations.flatMap((text) => {
          const [name, value] = text.split(':');
          return [name!.trim(), value!.trim(), '0'];
        }),
      ];
    },
    matchedStyles: (node) => this.#entry(node).node.matched,
    nodeOf: (wire) => FIRST + wire,
    nodeText: (node) => this.#entry(node).node.text,
    nodeType: (node) => this.#entry(node).type,
    parentNode: (node) => this.#entry(node).parent,
    shadowHost: (node) => this.#entry(node).host,
    shadowRoot: (node) => this.#entry(node).shadow,
    tagName: (node) => this.#entry(node).node.tag ?? '',
    wireId: (node) =>
      this.#entry(node).node.drawn === undefined ? undefined : node - FIRST,
    createInspectorSheet: (css) => {
      this.edits.push(['create', css]);
      return this.#sheets.push(css) - 1;
    },
    replaceInspectorSheet: (sheet, css) => {
      this.edits.push(['replace', sheet, css]);
      this.#sheets[sheet] = css;
    },
    removeInspectorSheet: (sheet) => {
      this.edits.push(['remove', sheet]);
    },
    setAttribute: (node, name, value) => {
      const entry = this.#entry(node).node;
      entry.attributes = { ...entry.attributes, [name]: value };
      this.edits.push([name, entry.tag, value]);
    },
    removeAttribute: (node, name) => {
      const entry = this.#entry(node).node;
      const { [name]: _removed, ...others } = entry.attributes ?? {};
      entry.attributes = others;
      this.edits.push([name, entry.tag]);
    },
  };

  /** The page's elements are the nodes themselves. */
  idOf(target: unknown): number | null {
    const number = this.#numbers.get(target as FakeNode);
    return number === undefined ? null : number - FIRST;
  }

  readonly elementOf = (wire: number): HTMLElement | undefined => {
    const { drawn } = this.#entry(FIRST + wire).node;
    return drawn && { getBoundingClientRect: () => drawn } as HTMLElement;
  };
}

export type FakeView = InspectableView & {
  inspectedCard: InspectedCard | undefined;
  /** Shows `card` as the view does: the end of the last one, then `load`. */
  show(card: FakeCard | undefined): void;
  /** What `elementsFromPoint` answers, and the points it was asked for. */
  hits: unknown[];
  points: number[][];
};

/** A view at (40, 30) with a border of 2 px and a padding of 8 px, so its content box is at (50, 40). */
export function fakeView(card?: FakeCard): FakeView {
  const view = Object.assign(new EventTarget(), {
    url: 'https://cards.example/card.web.bundle',
    inspectedCard: card,
    hits: [],
    points: [] as number[][],
    getBoundingClientRect: () => ({
      left: 40,
      top: 30,
      right: 460,
      bottom: 350,
    }),
    shadowRoot: {
      elementsFromPoint: (x: number, y: number) => {
        view.points.push([x, y]);
        return view.hits;
      },
    },
    show(next: FakeCard | undefined) {
      view.inspectedCard = undefined;
      view.inspector?.reset(false);
      view.inspectedCard = next;
      if (next !== undefined) view.dispatchEvent(new Event('load'));
    },
  }) as unknown as FakeView;
  return view;
}

/** The computed style of `fakeView`'s element, for the global `getComputedStyle`. */
export function viewStyle(): Partial<CSSStyleDeclaration> {
  return Object.fromEntries(
    ['Left', 'Top', 'Right', 'Bottom'].flatMap((side) => [
      [`border${side}Width`, '2px'],
      [`padding${side}`, '8px'],
    ]),
  );
}
