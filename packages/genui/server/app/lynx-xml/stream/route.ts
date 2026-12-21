// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  normalizeLynxXmlArtifact,
  toNativeLynxXmlArtifact,
} from '@lynx-js/genui-lynx-xml';

import { getLynxXmlAgentService } from '../../../service/lynx-xml/lynx-xml-agent.js';
import type { LynxXmlChatOptions } from '../../../service/lynx-xml/lynx-xml-agent.js';
import { createTextStreamRoute } from '../../common/text-stream-route.js';
import { publishLynxXmlArtifact } from '../artifact-publisher.js';

export default createTextStreamRoute({
  scope: 'lynx-xml',
  path: '/lynx-xml/stream',
  getService: getLynxXmlAgentService,
  parseOptions(body) {
    const options: LynxXmlChatOptions = {};
    if (
      body.stylePreset !== undefined && body.stylePreset !== false
      && body.stylePreset !== 'default'
    ) {
      return { ok: false, error: 'stylePreset must be false or "default"' };
    }
    if (body.stylePreset) options.stylePreset = body.stylePreset;
    return { ok: true, options };
  },
  normalizeFinalText: normalizeLynxXmlArtifact,
  publishFinalText: source =>
    publishLynxXmlArtifact(toNativeLynxXmlArtifact(source)),
});
