// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { ComponentType } from 'preact';

import type { PatchList, PatchOptions } from '../../lifecycle/patch/commit.js';

export type TransferProps = Record<string, unknown>;
export type ComponentProvider = (instance: { transferId: string }) => ComponentType<TransferProps>;
export interface TransferInstance {
  transferId: string;
}
export interface CreateTransfer extends TransferInstance {
  componentName: string;
  initialProps: TransferProps;
}
export interface UpdateTransfer extends TransferInstance {
  props: TransferProps;
}
export interface SyncFirstScreen extends TransferInstance {
  snapshot: string;
}
export interface UpdateMainThread extends TransferInstance {
  reloadVersion: number;
  kind: 'hydrate' | 'update';
  patchList: PatchList;
  patchOptions: PatchOptions;
}

// The snapshot string is opaque to the native host. Its root carries the
// lifetime so a delayed first screen cannot hydrate a replacement instance.
export const RELOAD_VERSION = '__rootReloadVersion';
