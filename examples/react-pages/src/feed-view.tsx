// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { root, useInitData } from '@lynx-js/react';

import { Deal } from './Deal.js';
import './deal.css';

export function Card() {
  const data = useInitData() as Record<string, unknown>;
  return <Deal position={data['position']} />;
}
root.render(<Card />);
