// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// How the view and the engine's realm exchange the messages of
// `protocol.ts`. Both are on the page's thread, so a message is the object
// itself: nothing is copied or transferred.
//
// A message is delivered in a microtask of its own, in the order posted. Two
// things follow. It is never handled inside the call that posted it, so an
// entry into the engine and the application of a flush do not nest: a focus
// event the applier causes while it applies a flush is handled after that
// flush. And what is posted during a task is handled before the task ends,
// what those messages post included, so when the browser paints or
// dispatches its next event, every flush sent so far is in the document.
//
// The microtask runs a function of the page, also where `receive` is the
// engine realm's. Once the view has left the document its frame is gone, and a
// browser calls no function of that frame's realm itself, but a function of
// the page can still call one: the card's disposal needs that.

/** A `post` whose messages `receive` is called with, each in a microtask. */
export function deliverInMicrotasks<T>(
  receive: (message: T) => void,
): (message: T) => void {
  return (message) => {
    queueMicrotask(() => {
      receive(message);
    });
  };
}
