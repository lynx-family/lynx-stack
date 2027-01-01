// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The time limit on the end of a card's background script. The card in the
// engine's Worker waits for the script to have ended, and the page for the card
// to say so. The Worker may be busy with another card, so the page has the limit
// for itself too.

const DISPOSE_DEADLINE_MS = 1000;

/** `ended` or the time limit, whichever comes first. */
export async function withinDeadline(ended: Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, DISPOSE_DEADLINE_MS);
  });
  await Promise.race([ended, deadline]);
  clearTimeout(timer);
}
