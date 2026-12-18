// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { ComponentType } from 'preact';

import type { PatchList, PatchOptions } from '../../lifecycle/patch/commit.js';

export type PageProps = Record<string, unknown>;
export type ComponentProvider = (instance: { pageId: string }) => ComponentType<PageProps>;
export interface PageRegistration {
  provider: ComponentProvider;
  styleSheets: readonly string[];
}
export interface PageInstance {
  pageId: string;
}
export interface CreatePage extends PageInstance {
  componentName: string;
  initialProps: PageProps;
  viewport: PageViewport;
}
export interface UpdatePage extends PageInstance {
  props: PageProps;
}
// The first screen travels with its props so a reload cannot hydrate a different lifetime.
export interface PageFrame extends UpdatePage {
  componentName: string;
  version: number;
  snapshot: string;
}
export interface PagePatch extends PageInstance {
  patchList: PatchList;
  patchOptions: PatchOptions;
}

export interface NativePageEvents {
  __PageCreate: CreatePage;
  __PageResize: PageInstance & { viewport: PageViewport };
  __PageUpdate: UpdatePage;
  __PageReload: UpdatePage;
  __PageDestroy: PageInstance;
}
export interface PageMessages {
  __PageFrame: PageFrame;
  __PagePatch: PagePatch;
  __PageUpdate: UpdatePage & { version: number };
  __PageDestroy: PageInstance;
}
