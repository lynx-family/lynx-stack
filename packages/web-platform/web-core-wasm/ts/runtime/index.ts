// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The runtime entry: registers `EngineLynxViewInstance` as the factory the
// `LynxViewElement` element renders through. `ts/client/index.ts` imports it
// dynamically, as web-core's element imports its instance module
// (`LynxView.ts:23-27` upstream), so defining the element waits for none of
// it.

import { setLynxViewInstanceFactory } from '../client/instance.ts';
import { EngineLynxViewInstance } from './instance.ts';

export { EngineLynxViewInstance } from './instance.ts';
export { addEngineFont, type EngineFont } from './fonts.ts';

setLynxViewInstanceFactory((init) => new EngineLynxViewInstance(init));
