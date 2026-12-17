// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { assembleLynxXmlArtifact } from '@lynx-js/genui/lynx-xml';

/** Use the same runtime and utility CSS for the editor and public example files. */
export function assembleLynxXmlExample(
  id: string | undefined,
  source: string,
): string {
  return assembleLynxXmlArtifact(source, {
    stylePreset: id === 'counter' ? 'default' : false,
  }).text;
}
