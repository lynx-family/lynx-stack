// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { LynxXMLAttribute, LynxXMLElementNode } from './parseLynxXML.js';

const asciiWhitespaceOnly = /^[ \t\n\r\f]*$/;
const nativeEventHandlerAttribute = /^on[a-z]+$/;
const textContainers = new Set(['text', 'inline-text']);

function formatError(offset: number, message: string): string {
  return `invalid TemplateBundle XML at offset ${offset}: ${message}`;
}

function validateAttributes(
  attributes: LynxXMLAttribute[],
  isPage: boolean,
  validateAttribute?: (name: string, isPage: boolean) => string | undefined,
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

    if (
      (lowerName === 'id' || lowerName === 'class' || lowerName === 'style')
      && !attr.hasValue
    ) {
      return formatError(
        attr.offset,
        `attribute '${attr.name}' requires a value`,
      );
    }
  }
  return undefined;
}

/**
 * The result of validating a parsed `<page>` tree.
 *
 * @public
 */
export type ValidateLynxXMLPageResult =
  | { success: true }
  | { success: false; message: string };

interface ValidateFrame {
  node: LynxXMLElementNode;
  childIndex: number;
}

/**
 * Validates the static element, text, and attribute semantics of a parsed `<page>` tree without generating code.
 *
 * @param page - The page returned by `parseLynxXML`.
 * @param validateAttribute - Optional host check for the attribute name and whether it belongs to the page root. Return an error message to reject the attribute or `undefined` to accept it.
 * @returns `{ success: true }` when valid, or a validation error with a source offset.
 * @public
 */
export function validateLynxXMLPage(
  page: LynxXMLElementNode,
  validateAttribute?: (name: string, isPage: boolean) => string | undefined,
): ValidateLynxXMLPageResult {
  const pageAttrError = validateAttributes(
    page.attributes,
    true,
    validateAttribute,
  );
  if (pageAttrError !== undefined) {
    return { success: false, message: pageAttrError };
  }

  const stack: ValidateFrame[] = [{ node: page, childIndex: 0 }];

  while (stack.length > 0) {
    const frame = stack[stack.length - 1]!;
    if (frame.childIndex >= frame.node.children.length) {
      stack.pop();
      continue;
    }

    const child = frame.node.children[frame.childIndex++]!;
    const allowText = textContainers.has(frame.node.tag);

    if (child.type === 'text') {
      if (!allowText && !asciiWhitespaceOnly.test(child.value)) {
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
      let childTextLength = 0;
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
        childTextLength += grandChild.value.length;
      }
      if (textAttr && childTextLength > 0) {
        return {
          success: false,
          message: formatError(
            child.offset,
            '\'<raw-text>\' cannot specify both \'text\' attribute and text content',
          ),
        };
      }
      const rawAttrError = validateAttributes(
        child.attributes,
        false,
        validateAttribute,
      );
      if (rawAttrError !== undefined) {
        return { success: false, message: rawAttrError };
      }
      continue;
    }

    const attrError = validateAttributes(
      child.attributes,
      false,
      validateAttribute,
    );
    if (attrError !== undefined) {
      return { success: false, message: attrError };
    }
    stack.push({ node: child, childIndex: 0 });
  }

  return { success: true };
}
