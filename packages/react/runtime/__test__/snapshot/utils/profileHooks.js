// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { Component, options } from 'preact';

import { initProfileHook } from '../../../src/snapshot/debug/profileHooks.js';

export function installProfileHooksForTestThreads() {
  const originalOptions = { ...options };
  const originalSetState = Component.prototype.setState;
  const flags = {
    __MAIN_THREAD__,
    __BACKGROUND__,
    __LEPUS__,
    __JS__,
  };

  function restore() {
    for (const key of Object.keys(options)) delete options[key];
    Object.assign(options, originalOptions);
    Component.prototype.setState = originalSetState;
  }

  function install(main) {
    Object.assign(globalThis, {
      __MAIN_THREAD__: main,
      __BACKGROUND__: !main,
      __LEPUS__: main,
      __JS__: !main,
    });
    initProfileHook();
    const installed = { options: { ...options }, setState: Component.prototype.setState };
    restore();
    return installed;
  }

  let main;
  let background;
  try {
    main = install(true);
    background = install(false);
  } finally {
    restore();
    Object.assign(globalThis, flags);
  }

  // Native threads register hooks in separate VMs. Preserve those registrations
  // while the source-test harness switches both renderers in one JS realm.
  for (const key of Object.keys({ ...main.options, ...background.options })) {
    if (main.options[key] === originalOptions[key] && background.options[key] === originalOptions[key]) continue;
    options[key] = function(...args) {
      const installed = globalThis.__MAIN_THREAD__ ? main : background;
      return installed.options[key]?.apply(this, args);
    };
  }
  Component.prototype.setState = function(...args) {
    const installed = globalThis.__MAIN_THREAD__ ? main : background;
    return installed.setState.apply(this, args);
  };
}
