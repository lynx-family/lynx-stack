// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { LynxXMLResource } from '../parser/index.js';

/**
 * Groups scripts by thread and styles by cascade order, retaining every occurrence.
 *
 * @public
 */
export function groupLynxXMLResources<T extends LynxXMLResource>(
  resources: readonly T[],
): Record<LynxXMLResource['kind'], T[]> {
  const groups: Record<LynxXMLResource['kind'], T[]> = {
    main: [],
    background: [],
    style: [],
  };
  for (const resource of resources) groups[resource.kind].push(resource);
  return groups;
}

/**
 * Combines the resolved scripts of one thread into a single shared scope.
 *
 * @public
 */
export function mergeLynxXMLScripts(scripts: readonly string[]): string {
  // End trailing line comments and prevent a leading expression from
  // continuing the previous script's last statement.
  return scripts.join('\n;\n');
}
