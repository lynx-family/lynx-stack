import { resetGlobalCommitContext } from '../../../../src/core/commit-context.js';
import { hydrateRootChildrenIntoContext } from '../../../../src/element-template/background/hydrate.js';
import type { BackgroundElementTemplateInstance } from '../../../../src/element-template/background/instance.js';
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
    instanceId: 0,
    childNodes: [instance],
  } as unknown as BackgroundElementTemplateInstance;

  root.ownerDocument.takePatch();
  root.ownerDocument.removals.clear();
  resetGlobalCommitContext();
  if (!hydrateRootChildrenIntoContext([serialized], root)) {
    root.ownerDocument.takePatch();
    root.ownerDocument.removals.clear();
    resetGlobalCommitContext();
  }
  return root.ownerDocument.patch;
}
