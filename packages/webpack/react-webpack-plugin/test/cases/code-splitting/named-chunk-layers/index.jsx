/// <reference types="vitest/globals" />

import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { __root } from '@lynx-js/react/internal';

it('keeps both layers of a named lazy bundle without sending its creator across threads when HMR is disabled', async () => {
  const { ownerDocument } = __root;
  const previousPatch = ownerDocument.patch;
  ownerDocument.patch = [];
  try {
    const { Comp } = await import(/* webpackChunkName: "comp" */ './comp.jsx');
    const instance = ownerDocument.createElement(Comp().type);
    // With HMR disabled the lazy bundle already provides its main-thread creator.
    expect(ownerDocument.patch).toEqual([
      /* CreateElement */ 0,
      instance.type,
      instance.__id,
    ]);
  } finally {
    ownerDocument.patch = previousPatch;
  }

  // Both layers land in the bundle's own directory, and the main-thread code
  // reaches `lepusCode` instead of being merged into the background chunk.
  const tasmJSON = await readFile(
    resolve(__dirname, '.rspeedy/lazy-bundle/comp/tasm.json'),
    'utf-8',
  );
  const { lepusCode, manifest } = JSON.parse(tasmJSON);
  expect(lepusCode.root).toBeTruthy();
  expect(Object.keys(manifest)).toContain(
    '/.rspeedy/lazy-bundle/comp/background.js',
  );
});
