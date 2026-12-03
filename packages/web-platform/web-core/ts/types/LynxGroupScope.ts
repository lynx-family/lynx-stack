// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/**
 * How far views with the same `lynx-group-id` share a background worker.
 *
 * - `'document'`: between views in one document.
 * - `'page'`: also between the same-origin frames of one top-level page.
 */
export type LynxGroupScope = 'document' | 'page';
