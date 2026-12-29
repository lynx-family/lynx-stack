// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { root } from '@lynx-js/react';
import './index.css';

// The card's own CSS stays in `StyleInfo`; `scripts/css-custom-sections.ts`
// adds the two named sections beside it.
root.render(<view className='page' />);
