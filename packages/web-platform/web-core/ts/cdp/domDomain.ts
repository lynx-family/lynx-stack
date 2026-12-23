// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  CDP_INSPECTOR_STYLE_ATTRIBUTE,
  CDP_OVERLAY_ATTRIBUTE,
  CDPProtocolError,
} from './types.js';
import type * as CDP from './types.js';

interface DOMDomainHooks {
  emitEvent: <E extends keyof CDP.CDPEventMap>(
    event: E,
    params: CDP.CDPEventMap[E],
  ) => void;
  onDisable: () => void;
  onReset: () => void;
}

let nextFrameCounter = 1;
const INTERNAL_PLUMBING_TAGS = new Set(['iframe', 'link', 'style']);

function fail(message: string): never {
  throw new CDPProtocolError(message, -32000);
}

function createQuad(
  left: number,
  top: number,
  right: number,
  bottom: number,
): CDP.Quad {
  return [left, top, right, top, right, bottom, left, bottom];
}

function insetQuad(
  box: CDP.Quad,
  style: CSSStyleDeclaration,
  property: 'border' | 'padding' | 'margin',
): CDP.Quad {
  const suffix = property === 'border' ? '-width' : '';
  const sign = property === 'margin' ? -1 : 1;
  const edge = (side: string) =>
    (Number.parseFloat(style.getPropertyValue(`${property}-${side}${suffix}`))
      || 0) * sign;

  const left = box[0] + edge('left');
  const top = box[1] + edge('top');
  const right = Math.max(left, box[2] - edge('right'));
  const bottom = Math.max(top, box[5] - edge('bottom'));
  return createQuad(left, top, right, bottom);
}

function isHiddenElement(element: Element, isTopLevelShadowChild: boolean) {
  return (
    element.hasAttribute(CDP_OVERLAY_ATTRIBUTE)
    || element.hasAttribute(CDP_INSPECTOR_STYLE_ATTRIBUTE)
    || (isTopLevelShadowChild && INTERNAL_PLUMBING_TAGS.has(element.localName))
  );
}

function getFilteredChildren(
  parent: Node,
  isTopLevelShadowRoot: boolean,
): Node[] {
  return Array.from(parent.childNodes).filter((child) => {
    if (child.nodeType === Node.ELEMENT_NODE) {
      return !isHiddenElement(child as Element, isTopLevelShadowRoot);
    }
    if (child.nodeType === Node.TEXT_NODE) {
      const value = child.nodeValue ?? '';
      return isTopLevelShadowRoot ? value.trim() !== '' : value !== '';
    }
    return false;
  });
}

export class DOMDomain implements CDP.DOMNodeResolver {
  readonly frameId = `lynx-frame-${nextFrameCounter++}`;
  readonly #hooks: DOMDomainHooks;
  #enabled = false;
  #nextId = 1;
  #idToNode = new Map<number, Node>();
  #nodeToId = new Map<Node, number>();
  #documentRoot: DocumentFragment;

  constructor(readonly lynxView: HTMLElement, hooks: DOMDomainHooks) {
    this.#hooks = hooks;
    this.#documentRoot = document.createDocumentFragment();
    lynxView.addEventListener('load', this.#handleLoad);
  }

  enable(): CDP.EmptyResult {
    this.#enabled = true;
    return {};
  }

  disable(): CDP.EmptyResult {
    this.#enabled = false;
    this.#idToNode.clear();
    this.#nodeToId.clear();
    this.#hooks.onDisable();
    return {};
  }

  reset(notify = true): void {
    this.#idToNode.clear();
    this.#nodeToId.clear();
    this.#documentRoot = document.createDocumentFragment();
    this.#hooks.onReset();
    if (notify && this.#enabled) {
      this.#hooks.emitEvent('DOM.documentUpdated', {});
    }
  }

  dispose(): void {
    this.#enabled = false;
    this.lynxView.removeEventListener('load', this.#handleLoad);
    this.#idToNode.clear();
    this.#nodeToId.clear();
  }

  getNodeId(node: Node): number {
    let id = this.#nodeToId.get(node);
    if (id === undefined) {
      id = this.#nextId++;
      this.#nodeToId.set(node, id);
      this.#idToNode.set(id, node);
    }
    return id;
  }

  getContentViewport(): CDP.ContentViewport {
    const rect = this.lynxView.getBoundingClientRect();
    const style = getComputedStyle(this.lynxView);
    const borderBox = createQuad(rect.left, rect.top, rect.right, rect.bottom);
    const paddingBox = insetQuad(borderBox, style, 'border');
    const contentBox = insetQuad(paddingBox, style, 'padding');
    return {
      left: contentBox[0],
      top: contentBox[1],
      width: contentBox[2] - contentBox[0],
      height: contentBox[5] - contentBox[1],
    };
  }

  getBoxModel(
    params: CDP.CDPParams<'DOM.getBoxModel'>,
  ): CDP.CDPResult<'DOM.getBoxModel'> {
    return { model: this.computeBoxModel(this.resolveElement(params)) };
  }

  resolveElement(params: { nodeId?: number; backendNodeId?: number }): Element {
    const node = this.resolveNode(params);
    if (node.nodeType !== Node.ELEMENT_NODE) {
      fail('Node is not an Element');
    }
    return node as Element;
  }

  resolveNode(params: { nodeId?: number; backendNodeId?: number }): Node {
    const { nodeId, backendNodeId } = params;
    if (
      nodeId !== undefined
      && backendNodeId !== undefined
      && nodeId !== backendNodeId
    ) {
      fail('Could not find node with given id');
    }
    const id = nodeId ?? backendNodeId;
    const node = id !== undefined ? this.#idToNode.get(id) : undefined;
    return node ?? fail('Could not find node with given id');
  }

  getDocument(
    params?: CDP.CDPParams<'DOM.getDocument'>,
  ): CDP.CDPResult<'DOM.getDocument'> {
    const depth = params?.depth ?? 1;
    const pierce = params?.pierce ?? false;
    return {
      root: this.#serializeNode(this.#documentRoot, depth, pierce),
    };
  }

  getNodeForLocation(
    params: CDP.CDPParams<'DOM.getNodeForLocation'>,
  ): CDP.CDPResult<'DOM.getNodeForLocation'> {
    const shadowRoot = this.lynxView.shadowRoot
      ?? fail('Could not find node at given location');
    const viewport = this.getContentViewport();
    const clientX = viewport.left + params.x;
    const clientY = viewport.top + params.y;

    let hit = this.#hitTest(shadowRoot, clientX, clientY)
      ?? fail('Could not find node at given location');

    if (params.includeUserAgentShadowDOM) {
      let innerShadowRoot = (hit as HTMLElement).shadowRoot;
      while (innerShadowRoot) {
        const innerHit = this.#hitTest(innerShadowRoot, clientX, clientY);
        if (!innerHit || innerHit === hit) break;
        hit = innerHit;
        innerShadowRoot = (hit as HTMLElement).shadowRoot;
      }
    }

    const nodeId = this.getNodeId(hit);
    return { backendNodeId: nodeId, frameId: this.frameId, nodeId };
  }

  computeBoxModel(element: Element): CDP.BoxModel {
    const style = getComputedStyle(element);
    if (style.display === 'none') {
      fail('Could not compute box model.');
    }
    const rect = element.getBoundingClientRect();
    const viewport = this.getContentViewport();
    const border = createQuad(
      rect.left - viewport.left,
      rect.top - viewport.top,
      rect.right - viewport.left,
      rect.bottom - viewport.top,
    );
    const padding = insetQuad(border, style, 'border');
    const content = insetQuad(padding, style, 'padding');
    const margin = insetQuad(border, style, 'margin');
    return {
      content,
      padding,
      border,
      margin,
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    };
  }

  #handleLoad = (): void => {
    this.reset(true);
  };

  #serializeNode(
    node: Node,
    depth: number,
    pierce: boolean,
    parentId?: number,
  ): CDP.CDPNode {
    const isDocument = node === this.#documentRoot;
    const isElement = !isDocument && node.nodeType === Node.ELEMENT_NODE;
    const isShadowRoot = !isDocument
      && node.nodeType === Node.DOCUMENT_FRAGMENT_NODE;
    const nodeId = this.getNodeId(node);

    const serialized: CDP.CDPNode = {
      nodeId,
      backendNodeId: nodeId,
      nodeType: isDocument ? Node.DOCUMENT_NODE : node.nodeType,
      nodeName: isDocument ? '#document' : node.nodeName,
      localName: isElement ? (node as Element).localName : '',
      nodeValue: node.nodeValue ?? '',
    };
    if (parentId !== undefined) {
      serialized.parentId = parentId;
    }

    if (!isDocument && !isElement && !isShadowRoot) {
      return serialized;
    }

    let childNodes: Node[];
    if (isDocument) {
      const lynxShadowRoot = this.lynxView.shadowRoot;
      childNodes = lynxShadowRoot
        ? getFilteredChildren(lynxShadowRoot, true)
        : [];
    } else {
      childNodes = getFilteredChildren(node, false);
    }

    const nextDepth = depth > 0 ? depth - 1 : -1;
    serialized.childNodeCount = childNodes.length;
    if (depth !== 0) {
      serialized.children = childNodes.map((child) =>
        this.#serializeNode(child, nextDepth, pierce, nodeId)
      );
    }

    if (isDocument) {
      const lynxUrl = (this.lynxView as { url?: string }).url;
      serialized.documentURL = lynxUrl || document.URL;
      serialized.baseURL = document.baseURI;
      serialized.xmlVersion = '';
      return serialized;
    }

    if (isShadowRoot) {
      serialized.shadowRootType = (node as ShadowRoot).mode;
      return serialized;
    }

    const element = node as Element;
    const elementShadowRoot = (element as HTMLElement).shadowRoot;
    serialized.attributes = [...element.attributes].flatMap((attr) => [
      attr.name,
      attr.value,
    ]);
    if (pierce && elementShadowRoot) {
      serialized.shadowRoots = [
        this.#serializeNode(elementShadowRoot, depth, pierce, nodeId),
      ];
    }
    if (element.localName === 'slot') {
      serialized.distributedNodes = (element as HTMLSlotElement)
        .assignedNodes()
        .map((assigned) => ({
          nodeType: assigned.nodeType,
          nodeName: assigned.nodeName,
          backendNodeId: this.getNodeId(assigned),
        }));
    }
    return serialized;
  }

  #hitTest(
    root: ShadowRoot,
    clientX: number,
    clientY: number,
  ): Element | null {
    const isLynxShadow = root === this.lynxView.shadowRoot;
    return (
      root.elementsFromPoint(clientX, clientY).find(
        (element) =>
          root.contains(element)
          && !isHiddenElement(
            element,
            isLynxShadow && element.parentNode === root,
          ),
      ) ?? null
    );
  }
}
