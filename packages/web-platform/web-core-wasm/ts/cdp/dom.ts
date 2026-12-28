// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The DOM domain: the card's tree, which the engine's Worker answers
// (`ts/shared/inspector-calls.ts`), and the ids the other domains take.
//
// The page has plain elements where the card has its own, and nothing for a
// text node, a `raw-text` or what is not displayed, so the page is asked only
// what it alone knows: which element is drawn at a point. That element leads to
// the engine's node by its wire id.
//
// The root of every answer is the document, also while no card is shown: it is
// then empty. It has a key of its own and not the engine's number, since there
// is no engine then.

import {
  checkNumber,
  fail,
  invalid,
  NO_NODE,
  NOT_AN_ELEMENT,
} from '../shared/cdp-params.ts';
import type { InspectedCard } from '../shared/inspected-card.ts';
import type { InspectedNode } from '../shared/inspector-calls.ts';
import { ask } from './ask.ts';
import { boxModelOf, contentBox } from './box-model.ts';
import { NodeIds } from './node-ids.ts';
import type {
  CDPNode,
  CDPParams,
  CDPResult,
  EmptyResult,
  NodeReference,
} from './types.ts';
import type { InspectableView } from './view.ts';

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const DOCUMENT_NODE = 9;

/** The key of the document, which is no node number. */
const DOCUMENT = -1;

/** What an edit is refused with when there is no card, or it is over before the edit. */
export const NO_CARD = 'No card is shown';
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
    return this.view.inspectedCard ?? fail(NO_CARD);
  }

  /** The engine's number of the element `params` names; the engine refuses what is no element, or is gone. */
  element({ nodeId, backendNodeId }: NodeReference): number {
    const id = nodeId ?? backendNodeId;
    if (id === undefined || (backendNodeId ?? id) !== id) return fail(NO_NODE);
    const node = this.#ids.nodeOf(id) ?? fail(NO_NODE);
    if (node === DOCUMENT) return fail(NOT_AN_ELEMENT);
    return node;
  }

  async getDocument(
    { depth = 1, pierce = false }: NonNullable<CDPParams<'DOM.getDocument'>>,
  ): Promise<CDPResult<'DOM.getDocument'>> {
    if (!Number.isInteger(depth)) {
      invalid('Invalid parameters: depth must be an integer');
    }
    const page = await ask(
      this.view.inspectedCard,
      'tree',
      depth > 0 ? depth - 1 : depth,
      pierce,
    );
    const nodeId = this.#ids.idOf(DOCUMENT);
    return {
      root: {
        nodeId,
        backendNodeId: nodeId,
        nodeType: DOCUMENT_NODE,
        nodeName: '#document',
        localName: '',
        nodeValue: '',
        childNodeCount: page === undefined ? 0 : 1,
        ...(depth === 0 ? {} : {
          children: page === undefined ? [] : [this.#node(page, nodeId)],
        }),
        documentURL: this.view.url || document.URL,
        baseURL: document.baseURI,
        xmlVersion: '',
      },
    };
  }

  async getNodeForLocation(
    { x, y, includeUserAgentShadowDOM = false }: CDPParams<
      'DOM.getNodeForLocation'
    >,
  ): Promise<CDPResult<'DOM.getNodeForLocation'>> {
    checkNumber(x, 'x');
    checkNumber(y, 'y');
    const card = this.view.inspectedCard;
    const root = this.view.shadowRoot;
    if (card === undefined || root === null) return fail(NO_NODE_THERE);
    const { left, top } = contentBox(this.view);
    const wires = root.elementsFromPoint(left + x, top + y)
      .map((element) => card.idOf(element))
      .filter((wire) => wire !== null);
    const node = await ask(card, 'locate', wires, includeUserAgentShadowDOM)
      ?? fail(NO_NODE_THERE);
    const nodeId = this.#ids.idOf(node);
    return { backendNodeId: nodeId, frameId: this.frameId, nodeId };
  }

  async getBoxModel(
    params: CDPParams<'DOM.getBoxModel'>,
  ): Promise<CDPResult<'DOM.getBoxModel'>> {
    const node = this.element(params);
    const card = this.view.inspectedCard;
    const { numbers, wire } = await ask(card, 'box', node) ?? fail(NO_NODE);
    if (typeof numbers === 'string') return fail(numbers);
    const drawn = wire === undefined ? undefined : card?.elementOf(wire);
    return { model: boxModelOf(numbers, drawn, this.view) };
  }

  readonly #loaded = (): void => {
    this.reset(true);
  };

  #node(
    { node, type, name, text, attributes, childCount, children, shadowRoot }:
      InspectedNode,
    parentId: number,
  ): CDPNode {
    const nodeId = this.#ids.idOf(node);
    const common = { nodeId, backendNodeId: nodeId, parentId, nodeType: type };
    if (type === TEXT_NODE) {
      return { ...common, nodeName: '#text', localName: '', nodeValue: text };
    }
    const element = type === ELEMENT_NODE;
    return {
      ...common,
      nodeName: element ? name : '#document-fragment',
      localName: name,
      nodeValue: '',
      childNodeCount: childCount,
      ...(children === undefined ? {} : {
        children: children.map((child) => this.#node(child, nodeId)),
      }),
      ...(element ? { attributes } : { shadowRootType: 'user-agent' }),
      ...(shadowRoot === undefined ? {} : {
        shadowRoots: [this.#node(shadowRoot, nodeId)],
      }),
    };
  }
}
