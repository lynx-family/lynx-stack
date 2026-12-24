import { h } from 'preact';
import { expect } from 'vitest';
import { renderedTree, renderToElementTemplate, runCase } from '../_shared.js';

export function run() {
  return runCase(({ root, nativeLog }) => {
    const { rootRefs } = renderToElementTemplate(h('_et_foo', { attributeSlots: ['test'], $1: 'Hello' }));
    expect(__SerializeElementTemplate(rootRefs[0]!).childSlots).toMatchObject([null, [{ attributeSlots: ['Hello'] }]]);
    rootRefs.forEach(rootRef => __InsertNodeToElementTemplate(root, 0, rootRef, null));

    const rootChild = renderedTree(root).children[0]!;

    return {
      output: {
        rootChild,
      },
      files: {
        'native-log.txt': nativeLog,
      },
    };
  });
}
