// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { CommitContext } from '../../core/commit-context.js';
import { getReloadVersion } from '../../core/reload-version.js';
import { dropFunctionCallReturnIds } from '../../core/thread-function-call/return-value.js';
import type { RunWorkletCtxData } from '../../worklet-runtime/bindings/events.js';
import { formatElementTemplateUpdateCommands } from '../debug/alog.js';
import type { ElementTemplateUpdateCommandStream } from '../protocol/types.js';
import { createElementTemplateUpdateEvent } from '../protocol/update-event.js';
import type { ElementTemplateUpdateEvent } from '../protocol/update-event.js';

export function dropDelayedRunOnMainThreadReturnIds(
  delayedRunOnMainThreadPayload: readonly { resolveId: number }[] | undefined,
): void {
  if (delayedRunOnMainThreadPayload) {
    dropFunctionCallReturnIds(delayedRunOnMainThreadPayload.map(data => data.resolveId));
  }
}

export function packElementTemplateCommitUpdateEvent(
  commit: Pick<CommitContext, 'flushOptions' | 'flowIds'>,
  ops: ElementTemplateUpdateCommandStream,
  delayedRunOnMainThreadData: RunWorkletCtxData[] | undefined,
  isHydration = false,
): ElementTemplateUpdateEvent {
  if (typeof __ALOG__ !== 'undefined' && __ALOG__) {
    console.alog?.(
      (isHydration
        ? '[ReactLynxDebug] ElementTemplate hydrate update commands:\n'
        : '[ReactLynxDebug] ElementTemplate BTS -> MTS update:\n')
        + JSON.stringify(
          {
            ops: formatElementTemplateUpdateCommands(ops),
            flushOptions: commit.flushOptions,
            flowIds: commit.flowIds,
            isHydration: isHydration || undefined,
            delayedRunOnMainThreadDataCount: delayedRunOnMainThreadData?.length,
          },
          null,
          2,
        ),
    );
  }

  return createElementTemplateUpdateEvent({
    ops,
    flushOptions: commit.flushOptions,
    isHydration: isHydration || undefined,
    reloadVersion: getReloadVersion(),
    flowIds: commit.flowIds,
    delayedRunOnMainThreadData,
  });
}
