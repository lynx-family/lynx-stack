// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { PageRegistry } from '@lynx-js/react/experimental/page';

import sheet from './deal.css?sheet';
import { Deal } from './Deal.js';

PageRegistry.registerComponent('Deal', () => Deal, { styleSheets: [sheet] });
