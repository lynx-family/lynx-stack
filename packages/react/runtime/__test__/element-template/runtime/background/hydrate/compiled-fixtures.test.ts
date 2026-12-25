import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { beforeEach, describe, expect, it } from 'vitest';

import { formatElementTemplateUpdateCommands } from '../../../../../src/element-template/debug/alog.js';
import { clearTemplates } from '../../../test-utils/debug/registry.js';
import {
  assertOrUpdateTextFile,
  formatFixtureOutput,
  runFixtureTests,
} from '../../../test-utils/debug/fixtureRunner.js';
import { runCompiledHydrationScenario } from '../../../test-utils/debug/compiledHydrationScenario.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FIXTURES_DIR = path.resolve(__dirname, '../../../fixtures/background/hydrate-compiled');

describe('Compiled background hydrate fixtures', () => {
  beforeEach(() => {
    clearTemplates();
  });

  it('hydrates nested raw text in place when the main thread supplies the full slot tree', async () => {
    const sourcePath = path.join(FIXTURES_DIR, 'children.non-string-raw-text-key-on-main', 'index.tsx');
    const { before, stream, renderedText } = await runCompiledHydrationScenario({ sourcePath, mode: 'apply-patch' });
    const text = before.childSlots![0]![0]!;
    expect(text.attributeSlots).toEqual(['1']);
    expect(formatElementTemplateUpdateCommands(stream)).toEqual([
      { op: 'setAttribute', targetId: text.uid, attrSlotIndex: 0, value: '2' },
    ]);
    expect(renderedText).toBe('2');
  });

  runFixtureTests({
    fixturesRoot: FIXTURES_DIR,
    async run({ fixtureDir, fixtureName, update }) {
      const sourcePath = path.join(fixtureDir, 'index.tsx');
      if (!fs.existsSync(sourcePath)) {
        throw new Error(`Missing index.tsx for compiled hydration fixture "${fixtureName}".`);
      }

      const { stream } = await runCompiledHydrationScenario({ sourcePath, mode: 'root-slot-golden' });
      assertOrUpdateTextFile({
        path: path.join(fixtureDir, 'output.txt'),
        actual: formatFixtureOutput({ ops: formatElementTemplateUpdateCommands(stream) }),
        update,
        fixtureName,
        label: 'output',
      });
    },
  });
});
