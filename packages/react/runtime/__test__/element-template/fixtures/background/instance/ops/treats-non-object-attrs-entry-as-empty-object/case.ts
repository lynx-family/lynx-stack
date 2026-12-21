import {
  BackgroundElementTemplateInstance,
  pageElementTemplateRoot,
  resetGlobalCommitContext,
  runCase,
} from '../../_shared.js';

export function run() {
  return runCase(() => {
    const instance = new BackgroundElementTemplateInstance('view');
    instance.setAttribute('attributeSlots', [{ a: 1 }]);
    pageElementTemplateRoot.hydrated = true;
    instance.markMaterializedByHydration();
    resetGlobalCommitContext();

    instance.setAttribute('attributeSlots', [null]);
    const stream = pageElementTemplateRoot.patch;
    resetGlobalCommitContext();

    return stream;
  });
}
