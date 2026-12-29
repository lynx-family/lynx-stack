// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Asks the card's engine through `InspectedCard.ask`, whose answer is data, and
// makes the protocol's error of a refusal: an error that comes from the Worker
// has neither its class nor its code.

import { CDPProtocolError } from '../shared/cdp-params.ts';
import type { InspectedCard } from '../shared/inspected-card.ts';
import type { InspectorCalls } from '../shared/inspector-calls.ts';

/** Answers nothing when there is no card, or it is over before it answers. */
export async function ask<Call extends keyof InspectorCalls>(
  card: InspectedCard | undefined,
  call: Call,
  ...args: Parameters<InspectorCalls[Call]>
): Promise<ReturnType<InspectorCalls[Call]> | undefined> {
  const answer = await card?.ask(call, ...args);
  if (answer === undefined) return undefined;
  if ('refused' in answer) {
    const { message, code } = answer.refused;
    throw new CDPProtocolError(message, code);
  }
  return answer.value;
}
