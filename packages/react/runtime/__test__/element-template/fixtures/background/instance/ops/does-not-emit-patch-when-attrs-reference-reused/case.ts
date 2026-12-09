import {
  BackgroundElementTemplateInstance,
  pageElementTemplateRoot,
  resetGlobalCommitContext,
  runCase,
} from '../../_shared.js';

export function run() {
  return runCase(() => {
    const instance = new BackgroundElementTemplateInstance('view');
    const props = { a: 1 };
    instance.setAttribute('attributeSlots', [props]);
    pageElementTemplateRoot.hydrated = true;
    instance.markMaterializedByHydration();
    resetGlobalCommitContext();

    instance.setAttribute('attributeSlots', [props]);
    const stream = pageElementTemplateRoot.patch;
    resetGlobalCommitContext();

    return stream;
  });
}
