// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { options } from 'preact';
import type { Component } from 'preact';

import type { BackgroundFunctionScope } from '../../core/background-function/run-on-background.js';
import {
  COMPONENT,
  DIFFED,
  HOOKS,
  PARENT_DOM,
  PENDING_EFFECTS,
  RENDER,
  RENDER_CALLBACKS,
  VALUE,
} from '../../shared/render-constants.js';
import type { BackgroundSnapshotDocument } from '../snapshot/backgroundDocument.js';
import type { BackgroundSnapshotInstance } from '../snapshot/backgroundSnapshot.js';

let executingDocument: BackgroundSnapshotDocument | undefined;
let installed = false;

export function getExecutingSnapshotDocument(): BackgroundSnapshotDocument | undefined {
  return executingDocument;
}

export function createSnapshotFunctionScope(document: BackgroundSnapshotDocument): BackgroundFunctionScope {
  return {
    get disposed() {
      return document.disposed;
    },
    invoke: (fn, params) => withSnapshotDocument(document, () => fn(...params)),
    release: id => {
      document.backgroundContextIds.delete(id);
    },
  };
}

/** Execution identity only: node creation and patch collection never read this scope. */
export function withSnapshotDocument<T>(document: BackgroundSnapshotDocument, callback: () => T): T {
  const previous = executingDocument;
  executingDocument = document;
  try {
    return callback();
  } finally {
    executingDocument = previous;
  }
}

function scopeEffect(
  document: BackgroundSnapshotDocument,
  callback: () => void | (() => void),
): () => void | (() => void) {
  return () =>
    withSnapshotDocument(document, () => {
      const cleanup = callback();
      return typeof cleanup === 'function' ? () => withSnapshotDocument(document, cleanup) : cleanup;
    });
}

export function installSnapshotRootScope(): void {
  if (installed) return;
  installed = true;
  const scopedEffects = new WeakSet<() => unknown>();
  const scopedComponents = new WeakSet<Component>();
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const render = options[RENDER];
  options[RENDER] = vnode => {
    render?.(vnode);
    if (!__BACKGROUND__) return;
    const component = vnode[COMPONENT]!;
    const document = (component[PARENT_DOM]! as unknown as BackgroundSnapshotInstance).ownerDocument;
    if (!document.onCommit) return;
    if (!scopedComponents.has(component)) {
      scopedComponents.add(component);
      // eslint-disable-next-line @typescript-eslint/unbound-method
      const unmount = component.componentWillUnmount;
      if (unmount) {
        component.componentWillUnmount = function() {
          return withSnapshotDocument(document, () => unmount.call(this));
        };
      }
      // eslint-disable-next-line @typescript-eslint/unbound-method
      const didCatch = component.componentDidCatch;
      if (didCatch) {
        component.componentDidCatch = function(...args) {
          return withSnapshotDocument(document, () => didCatch.apply(this, args));
        };
      }
    }
    // Restore before invoking user code so re-entrant rendering cannot nest wrappers.
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const implementation = component.render;
    component.render = function(...args) {
      component.render = implementation;
      return withSnapshotDocument(document, () => implementation.apply(this, args));
    };
  };
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const diffed = options[DIFFED];
  options[DIFFED] = vnode => {
    if (__BACKGROUND__ && typeof vnode.type === 'function') {
      const component = vnode[COMPONENT];
      // Failed constructors and pre-render lifecycles can reach DIFFED before ownership is assigned.
      if (component && component[PARENT_DOM]) {
        const document = (component[PARENT_DOM] as unknown as BackgroundSnapshotInstance).ownerDocument;
        if (document.onCommit) {
          component[RENDER_CALLBACKS] = component[RENDER_CALLBACKS].map(callback => {
            if (typeof callback !== 'function') {
              const effect = callback[VALUE];
              if (!scopedEffects.has(effect)) {
                const scoped = scopeEffect(document, effect);
                scopedEffects.add(scoped);
                callback[VALUE] = scoped;
              }
              return callback;
            }
            if (scopedEffects.has(callback)) return callback;
            const scoped = function(this: Component) {
              return withSnapshotDocument(document, () => callback.call(this));
            };
            scopedEffects.add(scoped);
            return scoped;
          });
          const effects = component[HOOKS]?.[PENDING_EFFECTS] as { [VALUE]: () => void | (() => void) }[] | undefined;
          if (effects?.length) {
            for (const effect of effects) {
              const callback = effect[VALUE];
              if (scopedEffects.has(callback)) continue;
              const scoped = scopeEffect(document, callback);
              scopedEffects.add(scoped);
              effect[VALUE] = scoped;
            }
          }
        }
      }
    }
    diffed?.(vnode);
  };
}
