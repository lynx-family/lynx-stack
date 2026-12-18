// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { options } from 'preact';
import type { Component } from 'preact';

import type { PageTiming } from '../../core/performance.js';
import { lynxQueueMicrotask } from '../../shared/microtask.js';
import { PARENT_DOM, RENDER_COMPONENT, ROOT } from '../../shared/render-constants.js';
import { hook } from '../../shared/utils.js';

interface TimingContainer {
  ownerDocument?: {
    readonly timing?: PageTiming | undefined;
  };
}

let installed = false;
let elementTemplateRendering = false;
let renderGeneration = 0;

export function isElementTemplateRendering(): boolean {
  return elementTemplateRendering;
}

export function clearElementTemplateRenderScope(): void {
  elementTemplateRendering = false;
  renderGeneration++;
}

export function resetElementTemplateRenderScope(): void {
  clearElementTemplateRenderScope();
}

export function installElementTemplateRenderScopeHooks(): void {
  if (installed) {
    return;
  }
  installed = true;

  hook(options, RENDER_COMPONENT, (old, vnode, component: Component) => {
    old?.(vnode, component);
    if (__BACKGROUND__) {
      markPreactRenderInProgress(
        (component?.[PARENT_DOM] as TimingContainer | null | undefined)?.ownerDocument?.timing,
      );
    }
  });
  hook(options, ROOT, (old, vnode, parentDom: TimingContainer) => {
    old?.(vnode, parentDom);
    if (__BACKGROUND__) {
      markPreactRenderInProgress(parentDom?.ownerDocument?.timing);
    }
  });
}

function markPreactRenderInProgress(timing?: PageTiming): void {
  elementTemplateRendering = true;
  const generation = ++renderGeneration;
  lynxQueueMicrotask(() => {
    if (generation === renderGeneration) {
      elementTemplateRendering = false;
      timing?.clearPipeline();
    }
  });
}
