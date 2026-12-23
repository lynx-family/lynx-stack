// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { expect, it } from '@rstest/core';

import { parseLynxXMLResources } from '@lynx-js/lynx-xml/parser';
import { transformLynxXMLResources } from '@lynx-js/lynx-xml/transform';

it('maps resolved URLs per occurrence without changing the parsed document', () => {
  const doc = parseLynxXMLResources(`<lynx engine-version="4.2">
    <base href="https://example.org/app/"/>
    <script thread="main" src="./init.js"/>
    <style>.title { color: red; }</style>
    <script thread="background" async src="./init.js"/>
    <script thread="main">render()</script>
    <style src="./theme.css"/>
    <script thread="main" src="./init.js"/>
  </lynx>`);
  if (!doc.success) throw new Error(doc.error.formattedMessage);
  const { resources } = doc;
  const original = structuredClone(resources);
  const calls: string[] = [];
  const mapped = transformLynxXMLResources(resources, {
    resolveSrc(src, resource) {
      calls.push(resource.kind);
      return resource.kind === 'main'
        ? src
        : src.replace('https://example.org/app/', './');
    },
  });
  expect(calls).toEqual(['main', 'background', 'style', 'main']);
  expect(mapped).toEqual([
    original[0],
    original[1],
    { kind: 'background', src: './init.js', async: true },
    original[3],
    { kind: 'style', src: './theme.css', async: false },
    original[0],
  ]);
  expect(resources).toEqual(original);
  expect(transformLynxXMLResources(resources)).toEqual(original);
});
