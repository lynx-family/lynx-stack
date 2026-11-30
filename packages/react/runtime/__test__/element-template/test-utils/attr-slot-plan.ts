// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { MAIN_BUNDLE_URL_SENTINEL } from '../../../src/element-template/protocol/template-type.js';
import { __etAttrPlanBundle, type EtAttrPlan } from '../../../src/element-template/runtime/template/attr-slot-plan.js';

export function setEtAttrPlan(
  templateType: string,
  plan: EtAttrPlan | string | undefined,
): void {
  const delimiter = templateType.lastIndexOf(':');
  const bundleUrl = delimiter < 0 ? MAIN_BUNDLE_URL_SENTINEL : templateType.slice(0, delimiter);
  const templateKey = delimiter < 0 ? templateType : templateType.slice(delimiter + 1);
  __etAttrPlanBundle(bundleUrl)[templateKey] = plan;
}
