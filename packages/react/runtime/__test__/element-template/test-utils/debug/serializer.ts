// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { snapshotTree } from '../mock/mockNativePapi.js';

export function serializeToJSX(handle: ElementTemplateHandle): string {
  return serializeNode(snapshotTree(handle), '');
}

export function serializeChildrenToJSX(handle: ElementTemplateHandle): string {
  return snapshotTree(handle).children.map(child => serializeNode(child, '')).join('\n');
}

function serializeNode(element: ReturnType<typeof snapshotTree>, indent: string): string {
  const { tag, attributes, children } = element;
  if (tag === 'slot') {
    return children.map(child => serializeNode(child, indent)).join('\n');
  }
  const attrEntries = Object.entries(attributes).sort(([left], [right]) => left.localeCompare(right));

  const attrStr = attrEntries
    .map(([key, value]) => {
      if (typeof value === 'object' && value !== null) {
        return ` ${key}={${JSON.stringify(value)}}`;
      }
      return ` ${key}="${value}"`;
    })
    .join('');

  if (children.length === 0) {
    return `${indent}<${tag}${attrStr} />`;
  }

  const childrenStr = children
    .map((child) => serializeNode(child, indent + '  '))
    .join('\n');

  return `${indent}<${tag}${attrStr}>\n${childrenStr}\n${indent}</${tag}>`;
}

export function serializeBackgroundTree(node: any, indent = ''): string {
  const type = node.type === '_et_builtin_raw_text' ? 'raw-text' : node.type;
  // Normalize template keys for stability if needed, but here they seem deterministic
  // if (type.startsWith('_et_')) type = '_et_ANY';

  let attrStr = '';

  // Surface slot ids in background tree output to keep slot ordering/debugging readable.
  if (typeof node.partId === 'number' && node.partId !== -1) {
    attrStr += ` id=${node.partId}`;
  }

  let res = `${indent}<${type}${attrStr}`;
  if (type === 'raw-text') {
    res += ` text=${JSON.stringify(node.text)}`;
  }

  let child = node.firstChild;
  if (child) {
    res += '>\n';
    while (child) {
      res += serializeBackgroundTree(child, indent + '  ');
      child = child.nextSibling;
    }
    res += `${indent}</${type}>\n`;
  } else {
    res += ' />\n';
  }
  return res;
}
