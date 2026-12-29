// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The height a nested `LynxViewElement` (a card's `<frame>`) reports to the view
// that holds it.
//
// The outer view's engine lays the frame out and the nested view's engine
// lays the nested page out, so a frame whose height is automatic has a height
// only once the nested page has one. Both views are on this thread: the
// outer instance registers the element its applier created, and the nested
// one reports its page root's height after a flush that changed it. The
// report goes through this table and not through a DOM event, which a page
// could hear or send.

const owners = new WeakMap<Element, (height: number) => void>();

export function ownFrame(
  frame: Element,
  report: (height: number) => void,
): void {
  owners.set(frame, report);
}

export function reportFrameHeight(host: Element, height: number): void {
  owners.get(host)?.(height);
}
