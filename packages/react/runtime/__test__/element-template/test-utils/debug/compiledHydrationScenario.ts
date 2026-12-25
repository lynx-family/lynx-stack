import { vi } from 'vitest';

import type { BackgroundElementTemplateInstance } from '../../../../src/element-template/background/instance.js';
import { ElementTemplateLifecycleConstant } from '../../../../src/element-template/protocol/lifecycle-constant.js';
import type {
  ElementTemplateHydrateCommitContext,
  ElementTemplateUpdateCommandStream,
  SerializedEtNode,
} from '../../../../src/element-template/protocol/types.js';
import { applyElementTemplateUpdateCommands } from '../../../../src/element-template/runtime/patch.js';
import { elementTemplateRegistry } from '../../../../src/element-template/runtime/template/registry.js';
import { getRenderedElement, installMockNativePapi, snapshotTree } from '../mock/mockNativePapi.js';
import type { CompiledFixtureTarget } from './compiledFixtureCompiler.js';
import { loadCompiledFixturePair } from './compiledFixtureModule.js';
import { ElementTemplateEnvManager } from './envManager.js';
import { hydrateBackground } from './hydrate.js';
import { renderCompiledFixtureOnBackground, renderCompiledFixtureOnMainThread } from './compiledThreadRunner.js';

interface RunCompiledHydrationScenarioOptions {
  backgroundProps?: Record<string, unknown>;
  backgroundTarget?: CompiledFixtureTarget;
  mainProps?: Record<string, unknown>;
  mainTarget?: CompiledFixtureTarget;
  sourcePath: string;
  mode: 'root-slot-golden' | 'apply-patch';
}

export interface CompiledHydrationScenarioResult {
  after: BackgroundElementTemplateInstance;
  before: SerializedEtNode;
  stream: ElementTemplateUpdateCommandStream;
  renderedText?: string | null;
}

// The original background fixtures hydrate from slots directly on the
// rendered root. Keep that input contract separate from live DOM updates,
// which must retain children nested under static elements.
function rootSlotsForGolden(before: SerializedEtNode, handle: ElementTemplateHandle): SerializedEtNode {
  if (!('templateKey' in before)) return before;
  const childSlots: SerializedEtNode[][] = [];
  for (const child of snapshotTree(handle).children) {
    const index = child.attributes['slot-id'];
    if (child.tag === 'slot' && typeof index === 'number') {
      childSlots[index] = before.childSlots?.[index] ?? [];
    }
  }
  return { ...before, childSlots };
}

export async function runCompiledHydrationScenario(
  options: RunCompiledHydrationScenarioOptions,
): Promise<CompiledHydrationScenarioResult> {
  const {
    backgroundProps,
    backgroundTarget = 'JS',
    mainProps,
    mainTarget = 'LEPUS',
    sourcePath,
  } = options;

  vi.clearAllMocks();
  const mockNative = installMockNativePapi({ clearTemplatesOnCleanup: true });
  const envManager = new ElementTemplateEnvManager();
  envManager.resetEnv('background');
  envManager.setUseElementTemplate(true);

  const hydrationData: SerializedEtNode[] = [];
  const onHydrate = vi.fn().mockImplementation((event: { data: ElementTemplateHydrateCommitContext }) => {
    hydrationData.push(...(event.data.page.childSlots?.[0] ?? []));
  });
  lynx.getCoreContext().addEventListener(ElementTemplateLifecycleConstant.hydrate, onHydrate);

  try {
    const { backgroundModule, mainModule } = await loadCompiledFixturePair(sourcePath, {
      backgroundTarget,
      mainTarget,
    });
    renderCompiledFixtureOnMainThread(mainModule, envManager, mainProps);

    const before = hydrationData[0];
    if (!before) {
      throw new Error('Missing compiled main-thread hydration data.');
    }

    const after = renderCompiledFixtureOnBackground(backgroundModule, envManager, backgroundProps);
    if (!after) {
      throw new Error('Missing compiled background root child.');
    }

    const handle = elementTemplateRegistry.get(before.uid)!;
    if (options.mode === 'root-slot-golden') {
      const input = rootSlotsForGolden(before, handle);
      return { after, before: input, stream: hydrateBackground(input, after) };
    }

    const stream = hydrateBackground(before, after);
    envManager.switchToMainThread();
    applyElementTemplateUpdateCommands(stream, true);
    return { after, before, stream, renderedText: getRenderedElement(handle).textContent };
  } finally {
    envManager.switchToBackground();
    lynx.getCoreContext().removeEventListener(ElementTemplateLifecycleConstant.hydrate, onHydrate);
    envManager.setUseElementTemplate(false);
    mockNative.cleanup();
  }
}
