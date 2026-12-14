// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type {
  LynxXMLAttribute,
  LynxXMLElementNode,
} from '@lynx-js/lynx-xml/parser';

import {
  cssIdAttribute,
  lynxDefaultDisplayLinearAttribute,
  lynxDefaultOverflowVisibleAttribute,
  lynxDisposedAttribute,
  lynxElementTemplateMarkerAttribute,
  lynxEnableCSSInheritanceAttribute,
  lynxEntryNameAttribute,
  lynxPartIdAttribute,
  lynxUniqueIdAttribute,
} from '../constants.js';

const asciiWhitespaceOnly = /^[ \t\n\r\f]*$/;
const nativeEventHandlerAttribute = /^on[a-z]+$/;
const textContainers = new Set(['text', 'inline-text']);

// Host-owned internal attributes used by Web Core for element identity,
// scoping, disposal, list diffing, and template tracking. Letting declarative
// markup write them can break flushing, list wiring, or SSR page replacement.
const reservedElementAttributes = new Set([
  lynxUniqueIdAttribute.toLowerCase(),
  cssIdAttribute.toLowerCase(),
  lynxEntryNameAttribute.toLowerCase(),
  lynxDisposedAttribute.toLowerCase(),
  lynxElementTemplateMarkerAttribute.toLowerCase(),
  lynxPartIdAttribute.toLowerCase(),
  'update-list-info',
]);

const reservedPageAttributes = new Set([
  'part',
  lynxDefaultDisplayLinearAttribute.toLowerCase(),
  lynxEnableCSSInheritanceAttribute.toLowerCase(),
  lynxDefaultOverflowVisibleAttribute.toLowerCase(),
]);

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
  skipAttribute?: string,
): string | undefined {
  const seenLowerNames = new Set<string>();
  for (const attr of attributes) {
    const lowerName = attr.name.toLowerCase();
    if (seenLowerNames.has(lowerName)) {
      return formatError(attr.offset, `duplicate attribute '${attr.name}'`);
    }
    seenLowerNames.add(lowerName);

    if (
      reservedElementAttributes.has(lowerName)
      || (isPage && reservedPageAttributes.has(lowerName))
    ) {
      return formatError(
        attr.offset,
        `attribute '${attr.name}' is reserved by the Web runtime`,
      );
    }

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
 * The outcome of lowering a `<page>` element tree into a standalone main-thread
 * Element PAPI entry script.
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
 * Lowers a parsed `<page>` element tree into the card's `root` main-thread
 * Element PAPI script.
 *
 * The generated script registers a `{ once: true, capture: true }`
 * `__RenderPage` listener on `lynx.getEngine()`, so tree construction runs in
 * the capture phase of the engine's render cycle — after `processData` and SSR
 * handover cleanup, and ahead of any `__RenderPage` listener (including capture
 * listeners) registered by `<script thread="main">`.
 *
 * When `<script thread="main">` is also present, it is stored verbatim under a
 * sibling `lepusCode` chunk (`nextChunkName`) and loaded synchronously at the
 * end of `root` via `__LoadLepusChunk`. Each `lepusCode` chunk is already
 * evaluated inside its own strict function scope by both CSR (`decode.worker.ts`)
 * and SSR (`deploy.ts`), so neither script needs an extra IIFE wrapper.
 */
export function lowerLynxXMLPage(
  page: LynxXMLElementNode,
  nextChunkName?: string,
): LowerLynxXMLPageResult {
  const bodyLines: string[] = [];
  let nextNodeId = 1;
  let usesPageId = false;

  const pageAttrError = emitAttributes(
    bodyLines,
    '__n0',
    page.attributes,
    true,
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
  if (nextChunkName !== undefined) {
    lines.push(
      `if (!__LoadLepusChunk(${jsString(nextChunkName)})) {`,
      `  throw new Error(${
        jsString(`Failed to load main-thread script chunk: ${nextChunkName}`)
      });`,
      '}',
    );
  }

  return {
    success: true,
    script: lines.join('\n'),
  };
}
