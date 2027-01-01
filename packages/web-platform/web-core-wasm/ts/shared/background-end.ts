// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What the page posts to a card's background-thread Worker itself, besides
// web-core's messages: the name of the card in its start message, and the end
// of the card, by that name (`ts/background/end-card.ts`). Types alone.

import type { WorkerStartMessage } from '@lynx-js/web-core/endpoints';

export interface CardStartMessage extends WorkerStartMessage {
  /** Names the card among all that may share the Worker, whichever frame they are of. */
  card: string;
}

export interface EndCardMessage {
  endCard: string;
}
