// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The background thread of a card in a runtime that does not run background
// scripts yet: every call does nothing. The main-thread side calls it where it
// will tell the background script something.

import type { BackgroundThreadCalls } from '../engine-realm/card-host.ts';

export class BackgroundThread implements BackgroundThreadCalls {
  start(): void {}

  addChunks(_name: string, _manifest: Record<string, string>): void {}

  publishEvent(): void {}

  publicComponentEvent(): void {}

  dispatchContextEvent(): void {}

  sendGlobalEvent(): void {}

  sendDevtoolEvent(): void {}

  sendNativeModuleEvent(): void {}

  updateGlobalProps(): void {}

  dispatchI18nResource(): void {}

  updateData(): Promise<void> {
    return Promise.resolve();
  }
}
