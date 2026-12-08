import { resetGlobalCommitContext } from '../../../../src/element-template/background/commit-context.js';
import { hydrateRootChildrenIntoContext } from '../../../../src/element-template/background/hydrate.js';
import {
  BackgroundElementTemplateInstance,
  pageElementTemplateRoot,
} from '../../../../src/element-template/background/instance.js';
import type {
  ElementTemplateUpdateCommandStream,
  SerializedEtNode,
} from '../../../../src/element-template/protocol/types.js';

export function hydrateBackground(
  serialized: SerializedEtNode,
  instance: BackgroundElementTemplateInstance,
): ElementTemplateUpdateCommandStream {
  const root = {
    ownerDocument: instance.ownerDocument,
    childNodes: [instance],
  } as unknown as BackgroundElementTemplateInstance;

  pageElementTemplateRoot.takeOps();
  resetGlobalCommitContext();
  if (!hydrateRootChildrenIntoContext([serialized], root)) {
    pageElementTemplateRoot.takeOps();
    resetGlobalCommitContext();
  }
  return pageElementTemplateRoot.ops;
}
