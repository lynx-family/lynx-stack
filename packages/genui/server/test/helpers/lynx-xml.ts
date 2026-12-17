// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/** Give mocked model text the document envelope required by XML finalization. */
export function lynxXmlTestText(text: string): string {
  const escaped = text.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
  return `<!doctype lynx>\n<lynx engine-version="4.2"><page><text>${escaped}</text></page></lynx>`;
}
