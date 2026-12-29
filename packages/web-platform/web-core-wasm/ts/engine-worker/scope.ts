// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The object that stands for a card's global object.
//
// All cards of the page run in one Worker and so share one global object, and
// each must have globals of its own. A card's text is compiled inside
// `with (scope) { … }` (`ts/engine-realm/compile.ts`): a bare name is looked up
// here first, and `globalThis` and `self` name this object. So what a card
// writes on `globalThis` it reads back by the bare name, and no other card sees
// it. The built-ins write the Lynx names here (`ts/engine-realm/card-host.ts`).
//
// The scope starts with the Worker's constructors and namespace objects, which
// include ECMAScript's, so that `globalThis.Object` and `globalThis.URL`
// are there and a card that replaces one does so for itself. A bare call of a
// function found by `with` gets the scope as its `this`, which a function of the
// Web API refuses, so those a card may reach are bound to the Worker's global.
// Any other name is not here: read bare, it is the Worker's own.
//
// `fetch` is the card's own function: the Worker's resolves a relative URL
// against the Worker's file, and a card means the document that holds its view.
//
// The object is ordinary, with `Object.prototype` behind it like a global
// object, and not a `Proxy`, through which every bare name of a card would go.
//
// The descriptors are read once, as the Worker starts, before any card runs.

import type { Natives } from '../engine-realm/card-host.ts';

/** ECMAScript's globals whose names have no capital. */
const LOWERCASE = [
  'decodeURI',
  'decodeURIComponent',
  'encodeURI',
  'encodeURIComponent',
  'escape',
  'eval',
  'isFinite',
  'isNaN',
  'parseFloat',
  'parseInt',
  'undefined',
  'unescape',
];

const OPERATIONS = [
  'atob',
  'btoa',
  'createImageBitmap',
  'queueMicrotask',
  'reportError',
  'structuredClone',
];

const OBJECTS = ['console', 'crypto', 'performance'];

function template(): PropertyDescriptorMap {
  const properties: PropertyDescriptorMap = {};
  for (const name of Object.getOwnPropertyNames(globalThis)) {
    if (!/^[A-Z]/.test(name) && !LOWERCASE.includes(name)) continue;
    const property = Object.getOwnPropertyDescriptor(globalThis, name)!;
    if ('value' in property) properties[name] = property;
  }
  const values = globalThis as unknown as Record<string, unknown>;
  const add = (name: string, value: unknown): void => {
    if (value === undefined) return;
    properties[name] = {
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    };
  };
  for (const name of OBJECTS) add(name, values[name]);
  for (const name of OPERATIONS) {
    add(
      name,
      (values[name] as ((...given: unknown[]) => unknown) | undefined)
        ?.bind(globalThis),
    );
  }
  return properties;
}

const shared = template();

/** The scope of one card; `baseUrl` answers the URL its `fetch` resolves against. */
export function createScope(natives: Natives, baseUrl: () => string): object {
  const scope = Object.defineProperties({}, shared);
  const own = (name: string, value: unknown, enumerable: boolean): void => {
    Object.defineProperty(scope, name, {
      value,
      writable: true,
      enumerable,
      configurable: true,
    });
  };
  own('globalThis', scope, false);
  own('self', scope, true);
  own(
    'fetch',
    // Rejects, as the browser's does, for what is no URL.
    async (input: RequestInfo | URL, init?: RequestInit) =>
      fetch(
        input instanceof Request ? input : new URL(input, baseUrl()),
        init,
      ),
    true,
  );
  own(
    'requestAnimationFrame',
    (callback: FrameRequestCallback) => natives.requestAnimationFrame(callback),
    true,
  );
  own('cancelAnimationFrame', (id: number) => {
    natives.cancelAnimationFrame(id);
  }, true);
  return scope;
}
