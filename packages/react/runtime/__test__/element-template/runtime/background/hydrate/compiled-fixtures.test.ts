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

  it('updates nested raw text in place during hydration', async () => {
    const sourcePath = path.join(FIXTURES_DIR, 'children.non-string-raw-text-key-on-main', 'index.tsx');
    const { before, stream, renderedJSX } = await runCompiledHydrationScenario({ sourcePath });
    const text = before.childSlots![0]![0]!;
    expect(text.attributeSlots).toEqual(['1']);
    expect(formatElementTemplateUpdateCommands(stream)).toEqual([
      { op: 'setAttribute', targetId: text.uid, attrSlotIndex: 0, value: '2' },
    ]);
    expect(renderedJSX).toBe('<view>\n  <text>\n    <raw-text text="2" />\n  </text>\n</view>');
  });

  runFixtureTests({
    fixturesRoot: FIXTURES_DIR,
    async run({ fixtureDir, fixtureName, update }) {
      const sourcePath = path.join(fixtureDir, 'index.tsx');
      if (!fs.existsSync(sourcePath)) {
        throw new Error(`Missing index.tsx for compiled hydration fixture "${fixtureName}".`);
      }

      const { stream } = await runCompiledHydrationScenario({ sourcePath });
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
