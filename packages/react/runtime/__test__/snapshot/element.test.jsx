import { pageSnapshotRoot } from '../../src/snapshot/lifecycle/root';
import { beforeEach, describe, expect, it } from 'vitest';

import { BackgroundSnapshotInstance } from '../../src/snapshot';

describe('BackgroundSnapshotInstance', () => {
  let root, child1, child2, child3;

  beforeEach(() => {
    root = pageSnapshotRoot.createElement(null);
    child1 = pageSnapshotRoot.createElement(null);
    child2 = pageSnapshotRoot.createElement(null);
    child3 = pageSnapshotRoot.createElement(null);
  });

  it('insertBefore', () => {
    root.insertBefore(child1);
    expect(root.childNodes).toEqual([child1]);
    root.insertBefore(child2, child1);
    expect(root.childNodes).toEqual([child2, child1]);
    root.insertBefore(child3, child1);
    expect(root.childNodes).toEqual([child2, child3, child1]);
    root.insertBefore(child3, child2);
    expect(root.childNodes).toEqual([child3, child2, child1]);
  });

  it('removeChild', () => {
    root.insertBefore(child1);
    root.insertBefore(child2);
    root.insertBefore(child3);
    expect(root.childNodes).toEqual([child1, child2, child3]);
    root.removeChild(child2);
    expect(child2.parentNode).toEqual(null);
    expect(root.childNodes).toEqual([child1, child3]);

    expect(() => root.removeChild(child2)).toThrowErrorMatchingInlineSnapshot(
      `[Error: The node to be removed is not a child of this node.]`,
    );
  });

  it('childNodes', () => {
    root.insertBefore(child1);
    root.insertBefore(child2);
    root.insertBefore(child3);
    expect(root.childNodes).toEqual([child1, child2, child3]);
  });
});
