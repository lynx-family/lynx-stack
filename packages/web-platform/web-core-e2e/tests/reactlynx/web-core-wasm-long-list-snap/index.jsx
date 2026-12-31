// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Every scroll of this list ends on the start of a row.
import { root } from '@lynx-js/react';

import { LongList } from '../web-core-wasm-long-list/long-list.jsx';

root.render(<LongList item-snap={{ factor: 0, offset: 0 }} />);
