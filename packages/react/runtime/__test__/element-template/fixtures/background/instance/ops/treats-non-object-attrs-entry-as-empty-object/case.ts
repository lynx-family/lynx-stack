import { BackgroundElementTemplateInstance, pageElementTemplateRoot, runCase } from '../../_shared.js';

export function run() {
  return runCase(() => {
    const instance = new BackgroundElementTemplateInstance('view');
    instance.setAttribute('attributeSlots', [{ a: 1 }]);
    pageElementTemplateRoot.hydrated = true;
    instance.markMaterializedByHydration();
    pageElementTemplateRoot.commit.reset();

    instance.setAttribute('attributeSlots', [null]);
    const stream = pageElementTemplateRoot.patch;
    pageElementTemplateRoot.commit.reset();

    return stream;
  });
}
