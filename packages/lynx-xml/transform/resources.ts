// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { LynxXMLResource } from '../parser/index.js';

/**
 * Options for rewriting external LynXML resource locations.
 *
 * @public
 */
export interface TransformLynxXMLResourcesOptions {
  /**
   * Map a resolved script or stylesheet URL to a new source for this consumer.
   * Return the original URL to keep it unchanged.
   *
   * @defaultValue Keep all original URLs.
   */
  resolveSrc?: (
    src: string,
    resource: Readonly<Extract<LynxXMLResource, { src: string }>>,
  ) => string;
}

/**
 * Remaps external scripts and styles in document order without changing the parsed resources.
 *
 * Inline content, repeated declarations and async flags are preserved.
 * The caller loads the returned sources.
 *
 * @example
 * ```ts
 * import { transformLynxXMLResources } from '@lynx-js/lynx-xml/transform';
 *
 * const resources = transformLynxXMLResources(doc.resources, {
 *   resolveSrc: (src, resource) =>
 *     resource.kind === 'style' ? src.replace('https://cdn.example/', './') : src,
 * });
 * ```
 * @public
 */
export function transformLynxXMLResources(
  resources: readonly LynxXMLResource[],
  { resolveSrc }: TransformLynxXMLResourcesOptions = {},
): LynxXMLResource[] {
  return resources.map(resource => {
    if (resource.src === undefined || !resolveSrc) return resource;
    const src = resolveSrc(resource.src, resource);
    return src === resource.src ? resource : { ...resource, src };
  });
}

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
