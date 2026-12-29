// Copyright 2023 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { Cloneable } from './Cloneable.js';
import type { NapiModulesMap } from './NapiModules.js';
import type {
  NativeModulesInitData,
  NativeModulesMap,
} from './NativeModules.js';

/**
 * The message that starts a card in the background thread worker.
 */
export interface WorkerStartMessage {
  /** The port for the RPC with the page. Transfer it along with the message. */
  mainThreadMessagePort: MessagePort;
  systemInfo?: Record<string, any>;
  initData: Cloneable;
  globalProps: Cloneable;
  cardType: string;
  customSections: Record<string, Cloneable>;
  nativeModulesMap: NativeModulesMap;
  nativeModulesInitData?: NativeModulesInitData;
  napiModulesMap: NapiModulesMap;
  entryTemplateUrl: string;
  isProfiling: boolean;
}
