import { afterEach, describe, expect, it } from 'vitest';

import { ElementTemplateEnvManager } from '../test-utils/debug/envManager.js';

const envManager = new ElementTemplateEnvManager();

describe('ElementTemplate native init', () => {
  const originalEnv = process.env['NODE_ENV'];

  afterEach(() => {
    process.env['NODE_ENV'] = originalEnv;
  });

  it('installs the shared timing hooks once across page resets', async () => {
    process.env['NODE_ENV'] = 'production';
    envManager.resetEnv('background');

    const { options } = await import('preact');
    const original = options.renderComponent;
    await import('../../../src/element-template/native/index.js');
    const installed = options.renderComponent;
    expect(installed).toBeDefined();
    expect(installed).not.toBe(original);

    const { pageElementTemplateRoot } = await import('../../../src/element-template/background/instance.js');
    pageElementTemplateRoot.reset();
    expect(options.renderComponent).toBe(installed);
  });
});
