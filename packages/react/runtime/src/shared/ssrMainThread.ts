// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

export const SSR_MTS_ATTRIBUTE = 'data-lynx-mts';

function isWorklet(value: unknown): boolean {
  return !!value && typeof value === 'object' && '_wkltId' in value && typeof value._wkltId === 'string';
}

function isGesture(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const { __isSerialized, type, gestures, id, callbacks, waitFor, simultaneousWith, continueWith } = value as Record<
    string,
    unknown
  >;
  if (__isSerialized !== true) return false;
  if (type === -1) {
    return Array.isArray(gestures) && gestures.every(child => isGesture(child));
  }
  return typeof id === 'number' && typeof type === 'number'
    && !!callbacks && typeof callbacks === 'object'
    && Object.values(callbacks).every(callback => isWorklet(callback))
    && [waitFor, simultaneousWith, continueWith].every(
      links => Array.isArray(links) && links.every((link: { id?: unknown } | null) => typeof link?.id === 'number'),
    );
}

// Only accept compiled main-thread props. In particular, never pass arbitrary
// attributes from the document to the spread updater.
export function isMainThreadBinding(key: string, value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  if (key === 'main-thread:gesture') {
    return isGesture(value);
  }
  if (key === 'main-thread:ref') {
    if ('_wvid' in value) return typeof value._wvid === 'number' && value._wvid < 0;
  } else if (!/^main-thread:(?:bind|catch|capture-bind|capture-catch|global-bind)[A-Za-z]+$/.test(key)) {
    return false;
  }
  return isWorklet(value);
}
