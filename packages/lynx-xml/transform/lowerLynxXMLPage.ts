// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { validateLynxXMLPage } from '../parser/index.js';
import type { LynxXMLAttribute, LynxXMLElementNode } from '../parser/index.js';

const textContainers = new Set(['text', 'inline-text']);

function jsString(value: string): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function createElementExpression(tag: string): string {
  switch (tag) {
    case 'view':
      return '__CreateView(__pid)';
    case 'text':
      return '__CreateText(__pid)';
    case 'image':
      return '__CreateImage(__pid)';
    case 'scroll-view':
      return '__CreateScrollView(__pid)';
    case 'frame':
      return '__CreateFrame(__pid)';
    case 'wrapper':
      return '__CreateWrapperElement(__pid)';
    default:
      return `__CreateElement(${jsString(tag)}, __pid)`;
  }
}

function emitAttributes(
  lines: string[],
  varName: string,
  attributes: LynxXMLAttribute[],
  skipAttribute?: string,
): void {
  for (const attr of attributes) {
    const lowerName = attr.name.toLowerCase();
    if (lowerName === skipAttribute) {
      continue;
    }
    if (lowerName === 'id') {
      lines.push(`__SetID(${varName}, ${jsString(attr.value)});`);
      continue;
    }
    if (lowerName === 'class') {
      lines.push(`__SetClasses(${varName}, ${jsString(attr.value)});`);
      continue;
    }
    if (lowerName === 'style') {
      lines.push(`__SetInlineStyles(${varName}, ${jsString(attr.value)});`);
      continue;
    }
    if (lowerName.startsWith('data-') && lowerName.length > 5) {
      const key = lowerName.slice(5);
      const value = attr.hasValue ? jsString(attr.value) : 'true';
      lines.push(`__AddDataset(${varName}, ${jsString(key)}, ${value});`);
      continue;
    }
    const value = attr.hasValue ? jsString(attr.value) : 'true';
    lines.push(
      `__SetAttribute(${varName}, ${jsString(lowerName)}, ${value});`,
    );
  }
}

/**
 * The generated main-thread script or a page validation error.
 *
 * @public
 */
export type LowerLynxXMLPageResult =
  | { success: true; script: string }
  | { success: false; message: string };

interface LowerFrame {
  node: LynxXMLElementNode;
  varName: string;
  parentVar: string | undefined;
  childIndex: number;
}

/**
 * Generates an Element PAPI script that creates a parsed `<page>` tree on the first render.
 *
 * @param page - The page returned by `parseLynxXML`.
 * @param validateAttribute - Optional host check for the attribute name and whether it belongs to the page root. Return an error message to reject the attribute or `undefined` to accept it.
 * @returns A script that registers a capture-phase render listener, or a validation error with a source offset.
 * @public
 */
export function lowerLynxXMLPage(
  page: LynxXMLElementNode,
  validateAttribute?: (name: string, isPage: boolean) => string | undefined,
): LowerLynxXMLPageResult {
  return lower(page, 'page', validateAttribute);
}

/**
 * Generates a function expression that builds and returns a detached view for a page ID.
 *
 * @param page - The page returned by `parseLynxXML`.
 * @returns A view builder expression or a validation error with a source offset.
 * @public
 */
export function lowerLynxXMLView(
  page: LynxXMLElementNode,
): LowerLynxXMLPageResult {
  return lower(page, 'view');
}

function lower(
  page: LynxXMLElementNode,
  root: 'page' | 'view',
  validateAttribute?: (name: string, isPage: boolean) => string | undefined,
): LowerLynxXMLPageResult {
  const validated = validateLynxXMLPage(page, validateAttribute);
  if (!validated.success) {
    return { success: false, message: validated.message };
  }

  const bodyLines: string[] = [];
  let nextNodeId = 1;
  let usesPageId = false;

  emitAttributes(bodyLines, '__n0', page.attributes);

  const stack: LowerFrame[] = [
    { node: page, varName: '__n0', parentVar: undefined, childIndex: 0 },
  ];

  while (stack.length > 0) {
    const frame = stack[stack.length - 1]!;
    if (frame.childIndex >= frame.node.children.length) {
      stack.pop();
      if (frame.parentVar !== undefined) {
        bodyLines.push(
          `__AppendElement(${frame.parentVar}, ${frame.varName});`,
        );
      }
      continue;
    }

    const child = frame.node.children[frame.childIndex++]!;
    const allowText = textContainers.has(frame.node.tag);

    if (child.type === 'text') {
      if (allowText && child.value.length > 0) {
        bodyLines.push(
          `__AppendElement(${frame.varName}, __CreateRawText(${
            jsString(child.value)
          }));`,
        );
      }
      continue;
    }

    const childVar = `__n${nextNodeId++}`;
    if (child.tag === 'raw-text') {
      const textAttr = child.attributes.find(
        (attr) => attr.name.toLowerCase() === 'text',
      );
      let childText = '';
      for (const grandChild of child.children) {
        if (grandChild.type === 'text') {
          childText += grandChild.value;
        }
      }
      const rawText = textAttr ? textAttr.value : childText;
      bodyLines.push(
        `var ${childVar} = __CreateRawText(${jsString(rawText)});`,
      );
      emitAttributes(
        bodyLines,
        childVar,
        child.attributes,
        textAttr ? 'text' : undefined,
      );
      bodyLines.push(`__AppendElement(${frame.varName}, ${childVar});`);
      continue;
    }

    usesPageId = true;
    bodyLines.push(
      `var ${childVar} = ${createElementExpression(child.tag)};`,
    );
    emitAttributes(bodyLines, childVar, child.attributes);
    stack.push({
      node: child,
      varName: childVar,
      parentVar: frame.varName,
      childIndex: 0,
    });
  }

  if (root === 'view') {
    return {
      success: true,
      script: `(function (__pid) {
  var __n0 = __CreateView(__pid);
  ${bodyLines.join('\n  ')}
  return __n0;
})`,
    };
  }

  const lines: string[] = [
    'lynx.getEngine().addEventListener("__RenderPage", function () {',
    '  var __n0 = __CreatePage("0", 0);',
  ];
  if (usesPageId) {
    lines.push('  var __pid = __GetElementUniqueID(__n0);');
  }
  for (const line of bodyLines) {
    lines.push(`  ${line}`);
  }
  lines.push('}, { once: true, capture: true });');
  return {
    success: true,
    script: lines.join('\n'),
  };
}
