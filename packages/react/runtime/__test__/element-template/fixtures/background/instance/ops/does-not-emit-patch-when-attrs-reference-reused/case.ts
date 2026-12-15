import { BackgroundElementTemplateInstance, pageElementTemplateRoot, runCase } from '../../_shared.js';

export function run() {
  return runCase(() => {
    const instance = new BackgroundElementTemplateInstance('view');
    const props = { a: 1 };
    instance.setAttribute('attributeSlots', [props]);
    pageElementTemplateRoot.hydrated = true;
    instance.markMaterializedByHydration();
    pageElementTemplateRoot.commit.reset();

    instance.setAttribute('attributeSlots', [props]);
    const stream = pageElementTemplateRoot.patch;
    pageElementTemplateRoot.commit.reset();

    return stream;
  });
}
