// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  formatLynxXmlValidationIssues,
  normalizeLynxXmlArtifact,
  toNativeLynxXmlArtifact,
  validateLynxXmlArtifact,
} from '@lynx-js/genui-lynx-xml';

import { getLynxXmlAgentService } from './lynx-xml-agent.js';
import type { LynxXmlChatOptions } from './lynx-xml-agent.js';
import type {
  ProtocolBenchAdapter,
  ProtocolBenchAdapterInput,
} from '../common/bench/protocol-adapter.js';
import type { ProtocolBenchAttemptResult } from '../common/bench/protocol-types.js';
import {
  resolveBenchRetryDelay,
  waitForBenchRetry,
} from '../common/bench/retry.js';
import type { BenchRetrySleep } from '../common/bench/retry.js';
import { benchAttemptTokenCounts } from '../common/bench/usage.js';
import { buildGenerationRepairMessages } from '../common/generation-repair.js';
import {
  GenerationPostprocessError,
  GenerationUpstreamError,
} from '../common/result.js';
import type { ChatMessage } from '../common/types.js';

export interface LynxXmlBenchAdapterOptions {
  generateRaw?: (
    messages: ChatMessage[],
    options: LynxXmlChatOptions,
    signal?: AbortSignal,
  ) => Promise<
    {
      text: string;
      usage: unknown;
      finishReason: unknown;
      metadata?: { modelOutput: string };
    }
  >;
  retryDelayMs?: number;
  sleep?: BenchRetrySleep;
}

function buildPrompt(input: ProtocolBenchAdapterInput): string {
  return [
    'Generate one self-contained Lynx XML UI for the benchmark scenario below.',
    `Scenario name: ${input.scenario.name}`,
    `Scenario type: ${input.scenario.type}`,
    `Scenario complexity: ${input.scenario.complexity}`,
    input.scenario.action ? `Required action: ${input.scenario.action}` : '',
    '',
    input.scenario.prompt,
    '',
    'Return one complete Lynx XML document with a declarative <page> directly inside <lynx>.',
    'Use local content and interactions. Do not load external resources, open URLs, or use network requests. Use a non-image presentation for image requests.',
  ].join('\n');
}

export function createLynxXmlBenchAdapter(
  options: LynxXmlBenchAdapterOptions = {},
): ProtocolBenchAdapter {
  const generateRaw = options.generateRaw
    ?? ((messages, chatOptions, signal) =>
      getLynxXmlAgentService().generateRaw(
        messages,
        chatOptions,
        undefined,
        signal,
      ));
  return {
    protocol: 'lynx-xml',
    async generate(input, signal) {
      signal?.throwIfAborted();
      const initialMessages: ChatMessage[] = [{
        role: 'user',
        content: buildPrompt(input),
      }];
      let messages = initialMessages;
      const attempts: ProtocolBenchAttemptResult[] = [];
      const maxAttempts = Number.isFinite(input.maxAttempts)
        ? Math.min(4, Math.max(1, Math.floor(input.maxAttempts)))
        : 1;
      let finalText = '';
      let nativeText = '';
      let finalErrors: string[] = [];
      let finalValid = false;
      for (let index = 1; index <= maxAttempts; index++) {
        signal?.throwIfAborted();
        const startedAt = performance.now();
        let generated: Awaited<ReturnType<typeof generateRaw>>;
        let postprocessError: GenerationPostprocessError | undefined;
        try {
          generated = await generateRaw(messages, {
            ...input.provider,
            resourceId: `genui-bench:${input.runId}:attempt-${index}`,
            disableAgentCache: true,
            maxRetries: 0,
            reasoningEffort: input.reasoningEffort,
            streamRawGeneration: true,
            onPerformanceEvent: input.onPerformanceEvent,
            enableWebSearch: false,
            enableImageGeneration: false,
            enableDesignGuidance: input.enableDesignGuidance !== false,
            ...(input.stylePreset ? { stylePreset: input.stylePreset } : {}),
          }, signal);
          signal?.throwIfAborted();
        } catch (error) {
          signal?.throwIfAborted();
          if (error instanceof GenerationPostprocessError) {
            generated = error.result;
            postprocessError = error;
          } else {
            const failed = error instanceof GenerationUpstreamError
              ? error.result
              : undefined;
            finalErrors = [
              error instanceof Error ? error.message : String(error),
            ];
            attempts.push({
              index,
              durationMs: Math.round(performance.now() - startedAt),
              ...benchAttemptTokenCounts(failed?.usage),
              ...(failed
                ? { usage: failed.usage, finishReason: failed.finishReason }
                : {}),
              valid: false,
              validationErrors: [...finalErrors],
              outputChars: failed?.text.length ?? 0,
            });
            const retryDelayMs = resolveBenchRetryDelay(error, index, options);
            if (index < maxAttempts && retryDelayMs !== undefined) {
              await waitForBenchRetry(retryDelayMs, signal, options.sleep);
              continue;
            }
            break;
          }
        }

        finalText = generated.text;
        let repairErrors: string[] = [];
        try {
          if (postprocessError) throw postprocessError;
          finalText = normalizeLynxXmlArtifact(generated.text);
          nativeText = toNativeLynxXmlArtifact(finalText);
          const staticCheck = validateLynxXmlArtifact(nativeText, {
            disallowBackgroundScript: true,
          });
          if (staticCheck.ok) {
            finalErrors = [];
            finalValid = true;
          } else {
            finalErrors = formatLynxXmlValidationIssues(staticCheck.issues);
            const shownText = generated.metadata?.modelOutput ?? generated.text;
            repairErrors = formatLynxXmlValidationIssues(staticCheck.issues, {
              genuiContract: true,
              includePositions: shownText === nativeText,
            });
            finalValid = false;
          }
        } catch (error) {
          finalErrors = [
            (error instanceof GenerationPostprocessError
              ? error
              : new GenerationPostprocessError(error, generated)).message,
          ];
          repairErrors = finalErrors;
          finalValid = false;
        }
        attempts.push({
          index,
          durationMs: Math.round(performance.now() - startedAt),
          ...benchAttemptTokenCounts(generated.usage),
          usage: generated.usage,
          valid: finalValid,
          validationErrors: [...finalErrors],
          outputChars: generated.text.length,
          finishReason: generated.finishReason,
        });
        if (finalValid) break;
        if (index < maxAttempts) {
          messages = buildGenerationRepairMessages({
            initialMessages,
            messages,
            result: {
              text: generated.metadata?.modelOutput ?? generated.text,
              finishReason: generated.finishReason,
            },
            repairPrompt:
              `Fix the following validation errors and return the complete Lynx XML artifact:\n${
                repairErrors.join('\n')
              }`,
          });
        }
      }
      return {
        attempts,
        finalValid,
        finalText,
        finalErrors,
        ...(finalValid
          ? {
            judgePayload: {
              kind: 'lynx-xml-source' as const,
              rawText: nativeText,
            },
          }
          : {}),
      };
    },
  };
}
