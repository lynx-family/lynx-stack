// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { relative } from 'node:path';

import type { LynxXMLResource } from '@lynx-js/lynx-xml/parser';
import { transformLynxXMLResources } from '@lynx-js/lynx-xml/transform';

type Thread = 'main' | 'background';
type Scripts = readonly LynxXMLResource[];

const require = createRequire(import.meta.url);
export const islandRuntimes: Record<Thread, string> = {
  main: require.resolve('../iife/mts.js'),
  background: require.resolve('../iife/bts.js'),
};

// Both hooks receive the original section. Keep the parsed document intact
// and reuse the resolved URLs regardless of which thread is built first.
const resolved = new WeakMap<Scripts, Scripts>();

function resolveScripts(scripts: Scripts): Scripts {
  const cached = resolved.get(scripts);
  if (cached) return cached;
  const result = transformLynxXMLResources(scripts, {
    resolveSrc(src, { kind }) {
      if (kind === 'style') return src;
      const { protocol, pathname } = new URL(src);
      if (protocol !== 'https:' && protocol !== 'http:') return src;
      const match =
        /\/@lynx-js\/lynx-runtime(?:@[^/]+)?\/dist\/iife\/(mts|bts)\.js$/.exec(
          pathname,
        );
      return match?.[1] === (kind === 'main' ? 'mts' : 'bts')
        ? islandRuntimes[kind]
        : src;
    },
  });
  resolved.set(scripts, result);
  return result;
}

export function transformIslandResources(
  resources: Scripts,
  section: Thread,
  file: string,
): Scripts {
  const scripts = resolveScripts(resources);
  const runtime = scripts.find(block => block.src === islandRuntimes[section]);
  if (!runtime?.src) return scripts;
  if (runtime !== scripts[0] || runtime.async) {
    throw new Error(
      `${file}: Lynx Runtime must be the first synchronous ${section} script`,
    );
  }
  const business = scripts.slice(1);
  if (business.some(block => block.src === runtime.src)) {
    throw new Error(`${file}: duplicate runtime for ${section}`);
  }
  return business;
}

// Both threads share a compilation hash. A resource key distinguishes pages
// within the bundle without exposing their paths.
function channelArgument(file: string): string {
  const key = createHash('sha256').update(relative(process.cwd(), file))
    .digest('hex').slice(0, 16);
  return `, "@lynx-js/islands:${key}:" + __webpack_hash__`;
}

export function transformIslandScript(
  source: string,
  section: Thread,
  sections: Record<Thread, Scripts>,
  file: string,
): string {
  const hasRuntime = (thread: Thread) =>
    resolveScripts(sections[thread])[0]?.src === islandRuntimes[thread];
  if (!hasRuntime(section)) return source;
  if (section === 'background' && !hasRuntime('main')) {
    throw new Error(
      `${file}: Island BTS runtime requires a main-thread runtime`,
    );
  }
  const channel = section === 'background' || hasRuntime('background')
    ? channelArgument(file)
    : '';
  const entry = section === 'main' ? 'module.exports.create = ' : '';
  const request = JSON.stringify(islandRuntimes[section]);
  const factory = `require(${request}).LynxIslandRuntime`;
  return `${entry}${factory}(function (LynxRuntime) {\n${source}\n}${channel});`;
}
