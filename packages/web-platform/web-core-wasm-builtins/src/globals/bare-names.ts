// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The names a realm puts on the scope of its card (the built-ins install them,
// a card's runtime adds its own), each used here by bare name. A built-in must
// reach every one of them through the `scope` it is given, or through a
// parameter that is the value: the cards of a page share the Worker, whose
// global has the browser's own `setTimeout` and others, so a bare name would
// resolve to something that is not the card's.
//
// The sources are checked with `lib: es2025`, `types: []` and no ambient
// declaration of a value, so none of these names exists for them and a bare
// use in a source fails the TypeScript build. Each line below must therefore fail
// too: a declaration that let one through (a `declare global`, a top-level
// `declare var`, a global `declare class`) leaves its `@ts-expect-error`
// unused, which fails that build. A new global a module installs
// belongs on this list.

// @ts-expect-error
setTimeout;
// @ts-expect-error
setInterval;
// @ts-expect-error
clearTimeout;
// @ts-expect-error
clearInterval;
// @ts-expect-error
queueMicrotask;
// @ts-expect-error
requestAnimationFrame;
// @ts-expect-error
cancelAnimationFrame;
// @ts-expect-error
AbortController;
// @ts-expect-error
AbortSignal;
// @ts-expect-error
WebSocket;
// @ts-expect-error
EventSource;
// @ts-expect-error
EventTarget;
// @ts-expect-error
Event;
// @ts-expect-error
self;
// @ts-expect-error
name;
// @ts-expect-error
console;
// @ts-expect-error
postMessage;
// @ts-expect-error
close;
// @ts-expect-error
onmessage;
// @ts-expect-error
reportError;
// @ts-expect-error
addEventListener;
// @ts-expect-error
removeEventListener;
// @ts-expect-error
dispatchEvent;
// @ts-expect-error
runWorklet;
// @ts-expect-error
lynx;
// @ts-expect-error
NativeModules;
// @ts-expect-error
SystemInfo;
// @ts-expect-error
__globalProps;
// @ts-expect-error
__Card__;
// @ts-expect-error
_AddEventListener;
// @ts-expect-error
_ReportError;
// @ts-expect-error
_SetSourceMapRelease;
// @ts-expect-error
__OnLifecycleEvent;
// @ts-expect-error
__LoadLepusChunk;
// @ts-expect-error
__LoadStyleSheet;
// @ts-expect-error
__AdoptStyleSheet;
// @ts-expect-error
__QueryComponent;
// @ts-expect-error
globDynamicComponentEntry;
// @ts-expect-error
bundleSupportLoadScript;
// @ts-expect-error
processData;
// @ts-expect-error
renderPage;
// @ts-expect-error
updatePage;
// @ts-expect-error
updateGlobalProps;
// @ts-expect-error
removeComponents;
// @ts-expect-error
__CreatePage;
// @ts-expect-error
__CreateElement;
// @ts-expect-error
__CreateWrapperElement;
// @ts-expect-error
__CreateText;
// @ts-expect-error
__CreateImage;
// @ts-expect-error
__CreateView;
// @ts-expect-error
__CreateScrollView;
// @ts-expect-error
__CreateRawText;
// @ts-expect-error
__CreateList;
// @ts-expect-error
__CreateFrame;
// @ts-expect-error
__AppendElement;
// @ts-expect-error
__InsertElementBefore;
// @ts-expect-error
__RemoveElement;
// @ts-expect-error
__ReplaceElement;
// @ts-expect-error
__ReplaceElements;
// @ts-expect-error
__SwapElement;
// @ts-expect-error
__SetClasses;
// @ts-expect-error
__SetID;
// @ts-expect-error
__GetID;
// @ts-expect-error
__GetTag;
// @ts-expect-error
__GetChildren;
// @ts-expect-error
__GetAttributeByName;
// @ts-expect-error
__GetAttributeNames;
// @ts-expect-error
__GetElementUniqueID;
// @ts-expect-error
__SetDataset;
// @ts-expect-error
__GetDataset;
// @ts-expect-error
__AddDataset;
// @ts-expect-error
__SetInlineStyles;
// @ts-expect-error
__AddInlineStyle;
// @ts-expect-error
__SetCSSId;
// @ts-expect-error
__SetAttribute;
// @ts-expect-error
__UpdateListCallbacks;
// @ts-expect-error
__AddEvent;
// @ts-expect-error
__GetEvent;
// @ts-expect-error
__GetEvents;
// @ts-expect-error
__SetEvents;
// @ts-expect-error
__AddEventListener;
// @ts-expect-error
__RemoveEventListener;
// @ts-expect-error
__SetGestureDetector;
// @ts-expect-error
__RemoveGestureDetector;
// @ts-expect-error
__GetPageElement;
// @ts-expect-error
__QuerySelector;
// @ts-expect-error
__QuerySelectorAll;
// @ts-expect-error
__InvokeUIMethod;
// @ts-expect-error
__GetComputedStyleByKey;
// @ts-expect-error
__ElementAnimate;
// @ts-expect-error
__FlushElementTree;
// @ts-expect-error
__AddClass;
// @ts-expect-error
__AddConfig;
// @ts-expect-error
__CreateComponent;
// @ts-expect-error
__ElementIsEqual;
// @ts-expect-error
__FirstElement;
// @ts-expect-error
__GetAttributes;
// @ts-expect-error
__GetClasses;
// @ts-expect-error
__GetComponentID;
// @ts-expect-error
__GetConfig;
// @ts-expect-error
__GetDataByKey;
// @ts-expect-error
__GetElementConfig;
// @ts-expect-error
__GetParent;
// @ts-expect-error
__LastElement;
// @ts-expect-error
__NextElement;
// @ts-expect-error
__SetConfig;
// @ts-expect-error
__UpdateComponentID;
// @ts-expect-error
__UpdateComponentInfo;
