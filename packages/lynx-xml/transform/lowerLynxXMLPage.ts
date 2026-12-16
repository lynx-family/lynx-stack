// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { LynxXMLAttribute, LynxXMLElementNode } from '../parser/index.js';

const asciiWhitespaceOnly = /^[ \t\n\r\f]*$/;
const nativeEventHandlerAttribute = /^on[a-z]+$/;
const textContainers = new Set(['text', 'inline-text']);

function jsString(value: string): string {
  return JSON.stringify(value)
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function formatError(offset: number, message: string): string {
  return `invalid TemplateBundle XML at offset ${offset}: ${message}`;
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
  isPage: boolean,
  validateAttribute?: (name: string, isPage: boolean) => string | undefined,
  skipAttribute?: string,
): string | undefined {
  const seenLowerNames = new Set<string>();
  for (const attr of attributes) {
    const lowerName = attr.name.toLowerCase();
    if (seenLowerNames.has(lowerName)) {
      return formatError(attr.offset, `duplicate attribute '${attr.name}'`);
    }
    seenLowerNames.add(lowerName);

    const error = validateAttribute?.(attr.name, isPage);
    if (error !== undefined) return formatError(attr.offset, error);

    if (nativeEventHandlerAttribute.test(lowerName)) {
      return formatError(
        attr.offset,
        `attribute '${attr.name}' is not supported; attach events in '<script thread="main">'`,
      );
    }

    if (lowerName === skipAttribute) {
      continue;
    }
    if (lowerName === 'id' || lowerName === 'class' || lowerName === 'style') {
      if (!attr.hasValue) {
        return formatError(
          attr.offset,
          `attribute '${attr.name}' requires a value`,
        );
      }
      if (lowerName === 'id') {
        lines.push(`__SetID(${varName}, ${jsString(attr.value)});`);
      } else if (lowerName === 'class') {
        lines.push(`__SetClasses(${varName}, ${jsString(attr.value)});`);
      } else {
        lines.push(
          `__SetInlineStyles(${varName}, ${jsString(attr.value)});`,
        );
      }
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
  return undefined;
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
  const bodyLines: string[] = [];
  let nextNodeId = 1;
  let usesPageId = false;

  const pageAttrError = emitAttributes(
    bodyLines,
    '__n0',
    page.attributes,
    true,
    validateAttribute,
  );
  if (pageAttrError !== undefined) {
    return { success: false, message: pageAttrError };
  }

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
      if (allowText) {
        if (child.value.length > 0) {
          bodyLines.push(
            `__AppendElement(${frame.varName}, __CreateRawText(${
              jsString(child.value)
            }));`,
          );
        }
      } else if (!asciiWhitespaceOnly.test(child.value)) {
        return {
          success: false,
          message: formatError(
            child.offset,
            `text content inside '<${frame.node.tag}>' must be wrapped in '<text>'`,
          ),
        };
      }
      continue;
    }

    if (child.tag === 'list' || child.tag === 'x-list') {
      return {
        success: false,
        message: formatError(
          child.offset,
          `'<${child.tag}>' is not supported in static '<page>' markup`,
        ),
      };
    }

    const childVar = `__n${nextNodeId++}`;
    if (child.tag === 'raw-text') {
      if (!allowText) {
        return {
          success: false,
          message: formatError(
            child.offset,
            '\'<raw-text>\' must be placed inside \'<text>\'',
          ),
        };
      }
      const textAttr = child.attributes.find(
        (attr) => attr.name.toLowerCase() === 'text',
      );
      if (textAttr && !textAttr.hasValue) {
        return {
          success: false,
          message: formatError(
            textAttr.offset,
            `attribute '${textAttr.name}' requires a value`,
          ),
        };
      }
      let childText = '';
      for (const grandChild of child.children) {
        if (grandChild.type === 'element') {
          return {
            success: false,
            message: formatError(
              grandChild.offset,
              '\'<raw-text>\' cannot contain child elements',
            ),
          };
        }
        childText += grandChild.value;
      }
      if (textAttr && childText.length > 0) {
        return {
          success: false,
          message: formatError(
            child.offset,
            '\'<raw-text>\' cannot specify both \'text\' attribute and text content',
          ),
        };
      }
      const rawText = textAttr ? textAttr.value : childText;
      bodyLines.push(
        `var ${childVar} = __CreateRawText(${jsString(rawText)});`,
      );
      const rawAttrError = emitAttributes(
        bodyLines,
        childVar,
        child.attributes,
        false,
        validateAttribute,
        textAttr ? 'text' : undefined,
      );
      if (rawAttrError !== undefined) {
        return { success: false, message: rawAttrError };
      }
      bodyLines.push(`__AppendElement(${frame.varName}, ${childVar});`);
      continue;
    }

    usesPageId = true;
    bodyLines.push(
      `var ${childVar} = ${createElementExpression(child.tag)};`,
    );
    const attrError = emitAttributes(
      bodyLines,
      childVar,
      child.attributes,
      false,
      validateAttribute,
    );
    if (attrError !== undefined) {
      return { success: false, message: attrError };
    }
    stack.push({
      node: child,
      varName: childVar,
      parentVar: frame.varName,
      childIndex: 0,
    });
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
