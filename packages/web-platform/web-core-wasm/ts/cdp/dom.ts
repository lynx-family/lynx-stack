// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The DOM domain: the card's tree, read from the engine, and the ids the other
// domains take.
//
// The page has plain elements where the card has its own, and nothing for a
// text node, a `raw-text` or what is not displayed, so the page is asked only
// what it alone knows: which element is drawn at a point. That element leads to
// the engine's node by its wire id.
//
// The root of every answer is the document, also while no card is shown: it is
// then empty. It has a key of its own and not the engine's number, since there
// is no engine then.

import { splitRecord } from '../builtins/record.ts';
import type { InspectedCard } from '../shared/inspected-card.ts';
import { boxModelOf, contentBox } from './box-model.ts';
import { NodeIds } from './node-ids.ts';
import { checkNumber, fail, invalid } from './params.ts';
import type {
  CDPNode,
  CDPParams,
  CDPResult,
  EmptyResult,
  NodeReference,
} from './types.ts';
import type { InspectableView } from './view.ts';

type EngineReads = InspectedCard['engine'];

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const DOCUMENT_NODE = 9;

/** The key of the document, which is no node number. */
const DOCUMENT = -1;

const NO_NODE = 'Could not find node with given id';
const NO_NODE_THERE = 'Could not find node at given location';

export interface DomHooks {
  /** The highlight ends. */
  onDisable(): void;
  /** The card the ids and the created sheets were of is gone. */
  onReset(): void;
  onDocumentUpdated(): void;
}

let frames = 0;

export class DomDomain {
  readonly frameId: string = `lynx-frame-${String(frames += 1)}`;
  readonly view: InspectableView;
  readonly #hooks: DomHooks;
  readonly #ids = new NodeIds();
  #enabled = false;

  constructor(view: InspectableView, hooks: DomHooks) {
    this.view = view;
    this.#hooks = hooks;
    view.addEventListener('load', this.#loaded);
  }

  enable(): EmptyResult {
    this.#enabled = true;
    return {};
  }

  disable(): EmptyResult {
    this.#enabled = false;
    this.#ids.clear();
    this.#hooks.onDisable();
    return {};
  }

  reset(notify: boolean): void {
    this.#ids.clear();
    this.#hooks.onReset();
    if (notify && this.#enabled) this.#hooks.onDocumentUpdated();
  }

  dispose(): void {
    this.view.removeEventListener('load', this.#loaded);
    this.#ids.clear();
  }

  idOf(node: number): number {
    return this.#ids.idOf(node);
  }

  /** The card shown now, for a method that needs one. */
  card(): InspectedCard {
    return this.view.inspectedCard ?? fail('No card is shown');
  }

  /** The engine's number of the element `params` names. */
  element({ nodeId, backendNodeId }: NodeReference): number {
    const id = nodeId ?? backendNodeId;
    if (id === undefined || (backendNodeId ?? id) !== id) return fail(NO_NODE);
    const node = this.#ids.nodeOf(id) ?? fail(NO_NODE);
    let type = DOCUMENT_NODE;
    if (node !== DOCUMENT) {
      const { engine } = this.view.inspectedCard ?? fail(NO_NODE);
      try {
        type = engine.nodeType(node);
      } catch {
        // The engine throws for the number of a node that is gone.
        return fail(NO_NODE);
      }
    }
    return type === ELEMENT_NODE ? node : fail('Node is not an Element');
  }

  getDocument(
    { depth = 1, pierce = false }: NonNullable<CDPParams<'DOM.getDocument'>>,
  ): CDPResult<'DOM.getDocument'> {
    if (!Number.isInteger(depth)) {
      invalid('Invalid parameters: depth must be an integer');
    }
    const engine = this.view.inspectedCard?.engine;
    const nodeId = this.#ids.idOf(DOCUMENT);
    return {
      root: {
        nodeId,
        backendNodeId: nodeId,
        nodeType: DOCUMENT_NODE,
        nodeName: '#document',
        localName: '',
        nodeValue: '',
        ...(engine === undefined
          ? this.#children([], depth, () => fail(NO_NODE))
          : this.#children(
            [engine.createPage()],
            depth,
            (child, below) => this.#node(engine, child, below, pierce, nodeId),
          )),
        documentURL: this.view.url || document.URL,
        baseURL: document.baseURI,
        xmlVersion: '',
      },
    };
  }

  getNodeForLocation(
    { x, y, includeUserAgentShadowDOM = false }: CDPParams<
      'DOM.getNodeForLocation'
    >,
  ): CDPResult<'DOM.getNodeForLocation'> {
    checkNumber(x, 'x');
    checkNumber(y, 'y');
    const card = this.view.inspectedCard;
    const root = this.view.shadowRoot;
    if (card === undefined || root === null) return fail(NO_NODE_THERE);
    const { left, top } = contentBox(this.view);
    for (const element of root.elementsFromPoint(left + x, top + y)) {
      const wire = card.idOf(element);
      let node = wire === null ? undefined : card.engine.nodeOf(wire);
      if (node === undefined) continue;
      if (!includeUserAgentShadowDOM) {
        for (const above of ancestry(card.engine, node)) {
          node = card.engine.shadowHost(above) ?? node;
        }
      }
      const nodeId = this.#ids.idOf(node);
      return { backendNodeId: nodeId, frameId: this.frameId, nodeId };
    }
    return fail(NO_NODE_THERE);
  }

  getBoxModel(
    params: CDPParams<'DOM.getBoxModel'>,
  ): CDPResult<'DOM.getBoxModel'> {
    const node = this.element(params);
    return { model: boxModelOf(this.card(), node, this.view) };
  }

  readonly #loaded = (): void => {
    this.reset(true);
  };

  #children(
    nodes: ArrayLike<number>,
    depth: number,
    describe: (node: number, depth: number) => CDPNode,
  ): Pick<CDPNode, 'childNodeCount' | 'children'> {
    if (depth === 0) return { childNodeCount: nodes.length };
    const below = depth > 0 ? depth - 1 : -1;
    return {
      childNodeCount: nodes.length,
      children: Array.from(nodes, (node) => describe(node, below)),
    };
  }

  #node(
    engine: EngineReads,
    node: number,
    depth: number,
    pierce: boolean,
    parentId: number,
  ): CDPNode {
    const nodeType = engine.nodeType(node);
    const nodeId = this.#ids.idOf(node);
    const common = { nodeId, backendNodeId: nodeId, parentId, nodeType };
    if (nodeType === TEXT_NODE) {
      return {
        ...common,
        nodeName: '#text',
        localName: '',
        nodeValue: engine.nodeText(node) ?? '',
      };
    }
    const children = this.#children(
      engine.childNodeIds(node),
      depth,
      (child, below) => this.#node(engine, child, below, pierce, nodeId),
    );
    if (nodeType !== ELEMENT_NODE) {
      return {
        ...common,
        nodeName: '#document-fragment',
        localName: '',
        nodeValue: '',
        ...children,
        shadowRootType: 'user-agent',
      };
    }
    const name = engine.tagName(node);
    const shadowRoot = pierce ? engine.shadowRoot(node) : undefined;
    return {
      ...common,
      nodeName: name,
      localName: name,
      nodeValue: '',
      ...children,
      attributes: splitRecord(engine.attributeNames(node)).flatMap((
        attribute,
      ) => [attribute, engine.getAttribute(node, attribute) ?? '']),
      ...(shadowRoot === undefined ? {} : {
        shadowRoots: [this.#node(engine, shadowRoot, depth, pierce, nodeId)],
      }),
    };
  }
}

/** `node` and what it is inside of, the host after its shadow root, to the document or the end of a detached tree. */
export function* ancestry(
  engine: EngineReads,
  node: number,
): Generator<number, void> {
  for (
    let at: number | undefined = node;
    at !== undefined;
    at = engine.shadowHost(at) ?? engine.parentNode(at)
  ) yield at;
}

/** Whether `node` is in the card's document. */
export function isConnected(engine: EngineReads, node: number): boolean {
  let last = node;
  for (const above of ancestry(engine, node)) last = above;
  return engine.nodeType(last) === DOCUMENT_NODE;
}
