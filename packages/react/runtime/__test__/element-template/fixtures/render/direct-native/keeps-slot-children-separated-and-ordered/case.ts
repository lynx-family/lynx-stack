import { h } from 'preact';
import { expect } from 'vitest';
import { renderedTree, renderToElementTemplate, runCase } from '../_shared.js';

export function run() {
  return runCase(({ root, nativeLog }) => {
    const { rootRefs } = renderToElementTemplate(h('_et_foo', { $0: 'A', $1: 'B' }));
    expect(__SerializeElementTemplate(rootRefs[0]!).childSlots).toMatchObject([
      [{ attributeSlots: ['A'] }],
      [{ attributeSlots: ['B'] }],
    ]);
    rootRefs.forEach(rootRef => __InsertNodeToElementTemplate(root, 0, rootRef, null));

    return {
      output: {
        rootChild: renderedTree(root).children[0]!,
      },
      files: {
        'native-log.txt': nativeLog,
      },
    };
  });
}
