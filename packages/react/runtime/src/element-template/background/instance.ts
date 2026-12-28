// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  getAttributeSlotUpdateOp,
  hasTimingFlagForCreate,
  prepareAttributeSlots as prepareRawAttributeSlots,
  queueRefAttributeSlotUpdates,
} from './attr-slots.js';
import { backgroundElementTemplateInstanceManager } from './manager.js';
import { isDirectOrDeepEqual } from '../../core/deep-equal.js';
import { createPageTiming } from '../../core/performance.js';
import type { PageTiming } from '../../core/performance.js';
import { ElementTemplateRefState, pageRefState } from '../prop-adapters/ref.js';
import { prepareSpreadUpdate } from '../prop-adapters/spread.js';
import { ElementTemplateUpdateOps } from '../protocol/opcodes.js';
import { ELEMENT_TEMPLATE_PAGE_HANDLE_ID, ELEMENT_TEMPLATE_PAGE_TYPE } from '../protocol/page.js';
import { parseElementTemplateType } from '../protocol/template-type.js';
import type {
  ElementTemplateHandleSlotsCommand,
  ElementTemplateUpdateCommandStream,
  RuntimeOptionsCommand,
  SerializableValue,
  TypedElementAttributesCommand,
  UpdateTypedListItemCommand,
} from '../protocol/types.js';
import type { ElementTemplateUpdateEvent } from '../protocol/update-event.js';
import { filterListItemPlatformInfoFromSpread } from '../runtime/list/platform-info.js';
import type { AuthoredPageAttributes } from '../runtime/page/authored-page.js';
import { getMainThreadDynamicAttrSlotKinds, hasMainThreadRefAttrSlot } from '../runtime/template/attr-slot-plan.js';
import type { EtAttrPlan } from '../runtime/template/attr-slot-plan.js';
import {
  TYPED_ELEMENT_ATTRIBUTES_SLOT_INDEX,
  TYPED_ELEMENT_ATTR_PLAN,
  TYPED_LIST_ATTR_PLAN,
} from '../runtime/template/typed-attributes.js';

export const BUILTIN_RAW_TEXT_TEMPLATE_KEY = '_et_builtin_raw_text';

function isBuiltinRawTextTemplateKey(type: string): boolean {
  return type === BUILTIN_RAW_TEXT_TEMPLATE_KEY;
}

function stringifyRawTextValue(value: SerializableValue | undefined): string {
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return '';
}

const EMPTY_LIST_ITEM_PLATFORM_INFO: Record<string, SerializableValue> = {};
const EMPTY_REMOVED_SUBTREE_HANDLE_IDS: number[] = [];

export class BackgroundElementTemplateRoot {
  constructor(
    readonly dispatchPatch?: (event: ElementTemplateUpdateEvent) => void,
    readonly refs: ElementTemplateRefState = new ElementTemplateRefState(),
    readonly timing: PageTiming | undefined = undefined,
  ) {}

  readonly cleanupTimers: Set<ReturnType<typeof setTimeout>> = new Set();
  hydrated = false;
  disposed = false;
  profiledPatchLength = 0;
  patch: ElementTemplateUpdateCommandStream = [];
  readonly removals: Set<BackgroundElementTemplateInstance> = new Set();

  shouldStartUpdatePipeline(): boolean {
    return this.hydrated;
  }

  createElement(type: string): BackgroundElementTemplateInstance {
    return type === 'list'
      ? new BackgroundListElementTemplateInstance(this)
      : new BackgroundElementTemplateInstance(type, undefined, this);
  }

  createElementNS(_namespace: string | null, type: string): BackgroundElementTemplateInstance {
    return this.createElement(type);
  }

  createTextNode(text: string | number): BackgroundElementTemplateInstance {
    return new BackgroundElementTemplateInstance(BUILTIN_RAW_TEXT_TEMPLATE_KEY, [String(text)], this);
  }

  takePatch(): ElementTemplateUpdateCommandStream {
    const patch = this.patch;
    this.profiledPatchLength += patch.length;
    this.patch = [];
    return patch;
  }

  takeRemovals(): BackgroundElementTemplateInstance[] {
    if (this.removals.size === 0) {
      return [];
    }
    // Each delayed cleanup owns its batch after the current commit is reset.
    const roots = [...this.removals];
    this.removals.clear();
    return roots;
  }

  reset(): void {
    this.timing?.resetTimingState();
    this.hydrated = false;
    this.patch = [];
    this.removals.clear();
  }
}

export const pageElementTemplateRoot: BackgroundElementTemplateRoot = /* @__PURE__ */ new BackgroundElementTemplateRoot(
  undefined,
  pageRefState,
  /* @__PURE__ */ createPageTiming(),
);

const OWNER_DOCUMENT = /* @__PURE__ */ Symbol('ownerDocument');

export class BackgroundElementTemplateInstance {
  get ownerDocument(): BackgroundElementTemplateRoot {
    return (this as unknown as { [OWNER_DOCUMENT]: BackgroundElementTemplateRoot })[OWNER_DOCUMENT];
  }

  public instanceId: number = 0; // Assigned by manager
  public type: string;

  public parent: BackgroundElementTemplateInstance | null = null;
  public firstChild: BackgroundElementTemplateInstance | null = null;
  public lastChild: BackgroundElementTemplateInstance | null = null;
  public nextSibling: BackgroundElementTemplateInstance | null = null;
  public previousSibling: BackgroundElementTemplateInstance | null = null;

  public __slotIndex: number = 0;

  // Shadow State for Hydration
  public attributeSlots: SerializableValue[];
  private rawAttributeSlots: readonly unknown[] | undefined;
  // Undefined until first creation. False marks an ended MTS lifetime,
  // whose prepared bindings cannot be reused on reattachment.
  protected isMaterializedOnMainThread: boolean | undefined;
  private listItemPlatformInfo: Record<string, SerializableValue> | undefined;

  get parentNode(): BackgroundElementTemplateInstance | null {
    return this.parent;
  }

  // Preact 11's `removeNode` calls `node.remove()` instead of
  // `parentNode.removeChild(node)`.
  remove(): void {
    this.parentNode?.removeChild(this);
  }

  get childNodes(): BackgroundElementTemplateInstance[] {
    const nodes: BackgroundElementTemplateInstance[] = [];
    let child = this.firstChild;
    while (child) {
      nodes.push(child);
      child = child.nextSibling;
    }
    return nodes;
  }

  get childSlots(): BackgroundElementTemplateInstance[][] {
    const childSlots: BackgroundElementTemplateInstance[][] = [];
    let child = this.firstChild;
    while (child) {
      (childSlots[child.__slotIndex] ??= []).push(child);
      child = child.nextSibling;
    }
    return childSlots;
  }

  public nodeType: number;

  constructor(
    type: string,
    initialAttributeSlots?: SerializableValue[],
    ownerDocument: BackgroundElementTemplateRoot = pageElementTemplateRoot,
  ) {
    (this as unknown as { [OWNER_DOCUMENT]: BackgroundElementTemplateRoot })[OWNER_DOCUMENT] = ownerDocument;
    this.type = type;
    this.nodeType = isBuiltinRawTextTemplateKey(type) ? 3 : 1;
    backgroundElementTemplateInstanceManager.register(this);
    if (initialAttributeSlots) {
      const preparedSlots = prepareRawAttributeSlots(this.type, this.instanceId, initialAttributeSlots);
      this.attributeSlots = preparedSlots;
      if (preparedSlots !== initialAttributeSlots) {
        this.rawAttributeSlots = initialAttributeSlots;
      }
    } else {
      this.attributeSlots = [];
    }
  }

  emitCreate(): void {
    if (this.isMaterializedOnMainThread) {
      return;
    }
    if (__DEV__ && this.instanceId === ELEMENT_TEMPLATE_PAGE_HANDLE_ID) {
      lynx.reportError(new Error('ElementTemplate patch has illegal handleId 0.'));
      return;
    }
    this.restoreManagerRegistration();

    // Walk the linked-list children once to build the slot-indexed handle list
    // for the createTemplate op. Going via `this.childSlots` would allocate
    // the full `Instance[][]` intermediate just to throw it away here.
    const serializedSlots: ElementTemplateHandleSlotsCommand = [];
    let child = this.firstChild;
    while (child) {
      (serializedSlots[child.__slotIndex] ??= []).push(child.instanceId);
      child = child.nextSibling;
    }
    const nativeTemplate = parseElementTemplateType(this.type);

    // Pass List item platform info to native with the create command for
    // serialization and List diffing.
    this.ownerDocument.patch.push(
      ElementTemplateUpdateOps.createTemplate,
      this.instanceId,
      nativeTemplate.templateKey,
      nativeTemplate.bundleUrl,
      this.attributeSlots,
      serializedSlots,
      this.listItemPlatformInfo === undefined
        ? null
        : { __listItemPlatformInfo: this.listItemPlatformInfo },
    );
    this.isMaterializedOnMainThread = true;
  }

  private needsMainThreadCreate(): boolean {
    return this.instanceId !== ELEMENT_TEMPLATE_PAGE_HANDLE_ID && !this.isMaterializedOnMainThread;
  }

  protected getAttributeSlotPlan(): EtAttrPlan | undefined {
    return undefined;
  }

  private markSubtreeDetachedFromMainThread(): void {
    if (this.instanceId !== ELEMENT_TEMPLATE_PAGE_HANDLE_ID) {
      this.isMaterializedOnMainThread = false;
    }
    let child = this.firstChild;
    while (child) {
      child.markSubtreeDetachedFromMainThread();
      child = child.nextSibling;
    }
  }

  releaseDetachedSubtreeFromManager(): void {
    if (this.parent !== null || this.isMaterializedOnMainThread) {
      return;
    }
    this.releaseSubtreeFromManager();
  }

  private restoreManagerRegistration(): void {
    const instances = backgroundElementTemplateInstanceManager.values;
    const existing = instances.get(this.instanceId);
    if (existing === this) {
      return;
    }
    if (existing) {
      throw new Error(`ElementTemplate handleId ${this.instanceId} is already bound.`);
    }
    instances.set(this.instanceId, this);
  }

  private releaseSubtreeFromManager(): void {
    const instances = backgroundElementTemplateInstanceManager.values;
    if (instances.get(this.instanceId) === this) {
      instances.delete(this.instanceId);
    }
    let child = this.firstChild;
    while (child) {
      child.releaseSubtreeFromManager();
      child = child.nextSibling;
    }
  }

  emitMainThreadCreateIfNeeded(): void {
    if (!this.needsMainThreadCreate()) {
      return;
    }
    // New descendants materialize at their own insert boundary, and lifetime
    // removal clears this flag recursively before a subtree is reattached.
    let child = this.firstChild;
    while (child) {
      child.emitMainThreadCreateIfNeeded();
      child = child.nextSibling;
    }
    // An unmaterialized subtree may receive attr updates before it is inserted;
    // prepare here so its materializing insert attaches the latest ref value.
    this.prepareAttributeSlotsForNative();
    const timing = this.ownerDocument.timing;
    if (
      timing?.pipeline
      && !timing.pipeline.needTimestamps
      && hasTimingFlagForCreate(this.type, this.attributeSlots, this.getAttributeSlotPlan())
    ) {
      timing.enableTimestamps();
    }
    this.emitCreate();
  }

  protected canEmitUpdatePatch(): boolean {
    return this.ownerDocument.hydrated && !this.needsMainThreadCreate();
  }

  protected cleanupDetachedChildForLifetimeRemoval(
    child: BackgroundElementTemplateInstance,
    canEmitUpdatePatch: boolean,
  ): void {
    if (canEmitUpdatePatch) {
      child.markSubtreeDetachedFromMainThread();
      // The removed JS object graph may outlive the detach until GC, so keep
      // it pending and tear it down on the Snapshot-aligned delayed boundary.
      this.ownerDocument.removals.add(child);
      child.queueRefCleanupForSubtree();
      return;
    }

    // Mirrors `shouldQueueRefEffects` in `setAttribute`: pre-hydration
    // commits and post-hydration materialized children publish their refs
    // to user effects. Post-hydration unmaterialized children defer attach
    // to `emitCreate`, which never fires for a subtree torn down before
    // insert — so cleaning up there would emit a spurious detach.
    const refAttachWasPublished = !this.ownerDocument.hydrated
      || !child.needsMainThreadCreate();
    if (refAttachWasPublished) {
      // Run before any tearDown below: `tearDown` clears `rawAttributeSlots`,
      // which `queueRefCleanupForSubtree` walks to enqueue the detach.
      child.queueRefCleanupForSubtree();
    }
    if (child.needsMainThreadCreate()) {
      // An unmaterialized subtree has no main-thread registry entry, so it
      // can be released from the background manager without delayed cleanup.
      child.tearDown();
    }
  }

  // DOM API for Preact
  appendChild(child: BackgroundElementTemplateInstance): void {
    this.insertBefore(child, null);
  }

  insertBefore(
    child: BackgroundElementTemplateInstance,
    beforeChild: BackgroundElementTemplateInstance | null,
  ): void {
    if (beforeChild === child) {
      throw new Error('Cannot insert a node before itself');
    }
    if (beforeChild && beforeChild.parent !== this) {
      throw new Error('Reference node is not a child of this parent');
    }

    const previousParent = child.parent;
    if (previousParent) {
      const shouldRecordOldListRemove = previousParent !== this
        && previousParent instanceof BackgroundListElementTemplateInstance
        && previousParent.canEmitUpdatePatch();
      previousParent.removeChild(child, true);
      if (shouldRecordOldListRemove) {
        this.ownerDocument.patch.push(
          ElementTemplateUpdateOps.removeNode,
          previousParent.instanceId,
          0,
          child.instanceId,
          EMPTY_REMOVED_SUBTREE_HANDLE_IDS,
        );
      }
    }

    child.parent = this;

    if (beforeChild) {
      child.nextSibling = beforeChild;
      child.previousSibling = beforeChild.previousSibling;

      if (beforeChild.previousSibling) {
        beforeChild.previousSibling.nextSibling = child;
      } else {
        this.firstChild = child;
      }
      beforeChild.previousSibling = child;
    } else {
      if (this.lastChild) {
        this.lastChild.nextSibling = child;
        child.previousSibling = this.lastChild;
      } else {
        this.firstChild = child;
      }
      this.lastChild = child;
      child.nextSibling = null;
    }

    if (!this.canEmitUpdatePatch()) {
      return;
    }

    const beforeId = (beforeChild && beforeChild.__slotIndex === child.__slotIndex) ? beforeChild.instanceId : 0;
    const containingListItem = getContainingListItem(child);
    const movedMainThreadRefHandleIds = collectMainThreadRefSubtreeHandleIds(child);
    child.emitMainThreadCreateIfNeeded();
    this.ownerDocument.patch.push(
      ElementTemplateUpdateOps.insertNode,
      this.instanceId,
      child.__slotIndex,
      child.instanceId,
      beforeId,
      containingListItem ? null : movedMainThreadRefHandleIds,
    );
    if (
      movedMainThreadRefHandleIds !== null
      && containingListItem
      && previousParent !== this
    ) {
      notifyListItemSubtreeUpdated(containingListItem, false);
    }
  }

  removeChild(child: BackgroundElementTemplateInstance, silent?: boolean): void {
    if (child.parent !== this) {
      throw new Error('Node is not a child of this parent');
    }

    const containingListItem = getContainingListItem(child);

    if (child.previousSibling) {
      child.previousSibling.nextSibling = child.nextSibling;
    } else {
      this.firstChild = child.nextSibling;
    }

    if (child.nextSibling) {
      child.nextSibling.previousSibling = child.previousSibling;
    } else {
      this.lastChild = child.previousSibling;
    }

    child.parent = null;
    child.nextSibling = null;
    child.previousSibling = null;

    const slotId = child.__slotIndex;
    if (silent) {
      return;
    }
    const canEmitUpdatePatch = this.canEmitUpdatePatch();
    if (canEmitUpdatePatch) {
      this.ownerDocument.patch.push(
        ElementTemplateUpdateOps.removeNode,
        this.instanceId,
        slotId,
        child.instanceId,
        collectElementTemplateSubtreeHandleIds(child),
      );
    }
    this.cleanupDetachedChildForLifetimeRemoval(child, canEmitUpdatePatch);
    if (
      canEmitUpdatePatch
      && containingListItem
      && collectMainThreadRefSubtreeHandleIds(child) !== null
    ) {
      notifyListItemSubtreeUpdated(containingListItem, false);
    }
  }

  tearDown(): void {
    // Recursively tear down children first
    let child = this.firstChild;
    while (child) {
      const next = child.nextSibling;
      child.tearDown();
      child = next;
    }

    // Clear references
    this.parent = null;
    this.firstChild = null;
    this.lastChild = null;
    this.previousSibling = null;
    this.nextSibling = null;

    this.attributeSlots = [];
    this.rawAttributeSlots = undefined;

    // Remove from manager
    if (backgroundElementTemplateInstanceManager.values.get(this.instanceId) === this) {
      backgroundElementTemplateInstanceManager.values.delete(this.instanceId);
    }
  }

  queueRefCleanupForSubtree(): void {
    if (this.rawAttributeSlots) {
      queueRefAttributeSlotUpdates(
        this.type,
        this,
        this.rawAttributeSlots,
        undefined,
        this.getAttributeSlotPlan(),
      );
    }

    let child = this.firstChild;
    while (child) {
      child.queueRefCleanupForSubtree();
      child = child.nextSibling;
    }
  }

  getRawAttributeSlot(attrSlotIndex: number): unknown {
    return this.rawAttributeSlots?.[attrSlotIndex] ?? this.attributeSlots[attrSlotIndex];
  }

  markMaterializedByHydration(): void {
    // Hydration has already registered the stable handle through updateId.
    // Future updates must not emit create for this existing main-thread template.
    this.isMaterializedOnMainThread = true;
  }

  prepareAttributeSlotsForNative(options?: { publishRefEffects?: boolean }): void {
    if (!this.rawAttributeSlots) {
      return;
    }
    this.attributeSlots = prepareRawAttributeSlots(
      this.type,
      this.instanceId,
      this.rawAttributeSlots,
      {
        ...(this.isMaterializedOnMainThread !== false && {
          previousPreparedSlots: this.attributeSlots,
          previousRawSlots: this.rawAttributeSlots,
        }),
        attributePlan: this.getAttributeSlotPlan(),
      },
    );
    if (options?.publishRefEffects ?? true) {
      queueRefAttributeSlotUpdates(
        this.type,
        this,
        undefined,
        this.rawAttributeSlots,
        this.getAttributeSlotPlan(),
      );
    }
  }

  prepareAttributeSlotsForHydration(): void {
    if (!this.rawAttributeSlots) {
      return;
    }
    // Hydrate only rebinds the selector marker to the stable handle. The ref was
    // already made visible to user effects on the pre-hydration commit path.
    this.prepareAttributeSlotsForNative({
      publishRefEffects: false,
    });
  }

  setAttribute(key: string, value: unknown): void {
    if (isBuiltinRawTextTemplateKey(this.type) && (key === '0' || key === 'data')) {
      this.text = String(value);
    } else if (key === '__listItemPlatformInfo') {
      const previous = this.getListItemPlatformInfo();
      this.listItemPlatformInfo = value == null
        ? undefined
        : filterListItemPlatformInfoFromSpread(
          value as Record<string, SerializableValue>,
        );
      const next = this.getListItemPlatformInfo();
      if (!isDirectOrDeepEqual(previous, next)) {
        notifyListItemSubtreeUpdated(this, true);
      }
    } else if (key === 'attributeSlots' && Array.isArray(value)) {
      const previousSlots = this.attributeSlots;
      const previousRawSlots = this.rawAttributeSlots ?? previousSlots;
      const doc = this.ownerDocument;
      const isHydrated = doc.hydrated;
      const canEmitUpdatePatch = isHydrated && !this.needsMainThreadCreate();
      // Pre-hydration commits must expose refs to effects, while post-hydration
      // unmaterialized nodes defer ref attach to create emission to avoid dupes.
      const shouldQueueRefEffects = !isHydrated || canEmitUpdatePatch;
      const nextSlots = prepareRawAttributeSlots(
        this.type,
        this.instanceId,
        value,
        {
          previousPreparedSlots: previousSlots,
          previousRawSlots,
          attributePlan: this.getAttributeSlotPlan(),
          timing: canEmitUpdatePatch ? doc.timing : undefined,
        },
      );
      if (shouldQueueRefEffects) {
        queueRefAttributeSlotUpdates(
          this.type,
          this,
          previousRawSlots,
          value,
          this.getAttributeSlotPlan(),
        );
      }
      this.rawAttributeSlots = nextSlots === value ? undefined : value;
      this.attributeSlots = nextSlots;
      if (!canEmitUpdatePatch) {
        return;
      }
      const patch = doc.patch;
      const maxLength = Math.max(previousSlots.length, nextSlots.length);
      for (let slotIndex = 0; slotIndex < maxLength; slotIndex += 1) {
        const previousValue = previousSlots[slotIndex];
        const nextValue = nextSlots[slotIndex];
        if (isDirectOrDeepEqual(previousValue, nextValue)) {
          continue;
        }
        const kind = getMainThreadDynamicAttrSlotKinds(this.type)?.get(slotIndex);
        const slotValue = nextValue ?? null;
        patch.push(
          getAttributeSlotUpdateOp(kind),
          this.instanceId,
          slotIndex,
          kind === 'spread' ? prepareSpreadUpdate(slotValue, previousValue) : slotValue,
        );
      }
    }
  }

  get text(): string {
    return stringifyRawTextValue(this.attributeSlots[0]);
  }
  set text(value: string) {
    if (!isBuiltinRawTextTemplateKey(this.type)) {
      return;
    }
    const text = String(value);
    if (this.attributeSlots[0] === text) {
      return;
    }
    this.rawAttributeSlots = undefined;
    this.attributeSlots = [text];
    if (!this.canEmitUpdatePatch()) {
      return;
    }
    this.ownerDocument.patch.push(ElementTemplateUpdateOps.setAttribute, this.instanceId, 0, text);
  }

  get data(): string {
    return this.text;
  }
  set data(value: string) {
    this.text = value;
  }

  getListItemPlatformInfo(): Record<string, SerializableValue> {
    return this.listItemPlatformInfo ?? EMPTY_LIST_ITEM_PLATFORM_INFO;
  }
}

export function getContainingListItem(
  instance: BackgroundElementTemplateInstance,
): BackgroundElementTemplateInstance | undefined {
  let child: BackgroundElementTemplateInstance = instance;
  let parent = child.parent;
  while (parent) {
    if (parent instanceof BackgroundListElementTemplateInstance) {
      return child;
    }
    child = parent;
    parent = child.parent;
  }
  return undefined;
}

function notifyListItemSubtreeUpdated(
  listItem: BackgroundElementTemplateInstance,
  isUpdatePlatformInfo: boolean,
): void {
  if (listItem.parent instanceof BackgroundListElementTemplateInstance) {
    listItem.parent.emitTypedListItemUpdate(listItem, isUpdatePlatformInfo);
  }
}

export class BackgroundTypedElementTemplateInstance extends BackgroundElementTemplateInstance {
  constructor(
    type: string,
    ownerDocument: BackgroundElementTemplateRoot = pageElementTemplateRoot,
  ) {
    super(type, undefined, ownerDocument);
    this.attributeSlots = [null];
  }

  override emitCreate(): void {
    if (this.isMaterializedOnMainThread) {
      return;
    }
    if (__DEV__ && this.instanceId === ELEMENT_TEMPLATE_PAGE_HANDLE_ID) {
      lynx.reportError(new Error('ElementTemplate patch has illegal handleId 0.'));
      return;
    }

    this.ownerDocument.patch.push(
      ElementTemplateUpdateOps.createTypedElement,
      this.instanceId,
      this.type,
      this.getTypedAttributesForCreate(),
      this.getChildSlotsForCreate(),
      this.getRuntimeOptionsForCreate(),
    );
    this.isMaterializedOnMainThread = true;
  }

  override setAttribute(key: string, value: unknown): void {
    if (key !== 'attributes') {
      super.setAttribute(key, value);
      return;
    }
    super.setAttribute('attributeSlots', [value]);
  }

  protected getTypedAttributesForCreate(): TypedElementAttributesCommand | null {
    return this.attributeSlots[TYPED_ELEMENT_ATTRIBUTES_SLOT_INDEX] as TypedElementAttributesCommand | null;
  }

  protected override getAttributeSlotPlan(): EtAttrPlan {
    return TYPED_ELEMENT_ATTR_PLAN;
  }

  protected getChildSlotsForCreate(): ElementTemplateHandleSlotsCommand | null {
    return null;
  }

  protected getRuntimeOptionsForCreate(): RuntimeOptionsCommand | null {
    return null;
  }
}

export class BackgroundPageRootInstance extends BackgroundTypedElementTemplateInstance {
  // Preact may render a keyed replacement before running the old Page's cleanup.
  // Only the current helper lifetime may clear the shared root attributes.
  private authoredPageLifetime: object | undefined;

  constructor(ownerDocument: BackgroundElementTemplateRoot = pageElementTemplateRoot) {
    super(ELEMENT_TEMPLATE_PAGE_TYPE, ownerDocument);
    backgroundElementTemplateInstanceManager.registerPageRoot(this);
    this.isMaterializedOnMainThread = true;
  }

  setAuthoredPageAttributes(
    lifetime: object,
    attributes: AuthoredPageAttributes,
  ): void {
    this.authoredPageLifetime = lifetime;
    this.setAttribute('attributes', attributes);
  }

  clearAuthoredPageAttributes(lifetime: object): void {
    if (this.authoredPageLifetime !== lifetime) {
      return;
    }
    this.authoredPageLifetime = undefined;
    this.setAttribute('attributes', null);
  }

  reconcileAuthoredPageAttributesOnHydration(
    mainThreadAttributes: TypedElementAttributesCommand | null,
  ): void {
    const backgroundAttributes = this.attributeSlots[TYPED_ELEMENT_ATTRIBUTES_SLOT_INDEX] as
      | TypedElementAttributesCommand
      | null;
    if (isDirectOrDeepEqual(mainThreadAttributes, backgroundAttributes)) {
      return;
    }
    this.ownerDocument.patch.push(
      ElementTemplateUpdateOps.setAttribute,
      this.instanceId,
      TYPED_ELEMENT_ATTRIBUTES_SLOT_INDEX,
      backgroundAttributes,
    );
  }
}

export class BackgroundListElementTemplateInstance extends BackgroundTypedElementTemplateInstance {
  constructor(ownerDocument: BackgroundElementTemplateRoot = pageElementTemplateRoot) {
    super('list', ownerDocument);
  }

  override emitCreate(): void {
    // Skip creation and candidate initialization for an existing List.
    if (this.isMaterializedOnMainThread) {
      return;
    }
    // The base class emits the List create command with the initial item UIDs
    // in childSlots.
    super.emitCreate();
    // Queue initial ref candidates after the List create command has been
    // emitted.
    if (!this.isMaterializedOnMainThread) {
      return;
    }
    const patch = this.ownerDocument.patch;
    let item = this.firstChild;
    while (item) {
      // Collect main-thread ref candidates separately for each direct item.
      // Passing false sends only ref candidates and leaves platformInfo null.
      patch.push(
        ElementTemplateUpdateOps.updateTypedListItem,
        this.instanceId,
        toUpdateTypedListItemCommand(item, false),
      );
      item = item.nextSibling;
    }
  }

  protected override getAttributeSlotPlan(): EtAttrPlan {
    return TYPED_LIST_ATTR_PLAN;
  }

  protected override getChildSlotsForCreate(): ElementTemplateHandleSlotsCommand {
    const childSlots: ElementTemplateHandleSlotsCommand = [];
    let child = this.firstChild;
    while (child) {
      // Group child UIDs by their logical slot.
      // Direct List children belong to slot 0, which MTS validates.
      (childSlots[child.__slotIndex] ??= []).push(child.instanceId);
      child = child.nextSibling;
    }
    return childSlots;
  }

  emitTypedListItemUpdate(child: BackgroundElementTemplateInstance, isUpdatePlatformInfo: boolean): void {
    if (!this.ownerDocument.hydrated || !this.isMaterializedOnMainThread) {
      return;
    }
    this.ownerDocument.patch.push(
      ElementTemplateUpdateOps.updateTypedListItem,
      this.instanceId,
      toUpdateTypedListItemCommand(child, isUpdatePlatformInfo),
    );
  }
}

export function toUpdateTypedListItemCommand(
  child: BackgroundElementTemplateInstance,
  isUpdatePlatformInfo: boolean,
): UpdateTypedListItemCommand {
  return {
    __etHandleRef: child.instanceId,
    type: child.type,
    platformInfo: isUpdatePlatformInfo ? child.getListItemPlatformInfo() : null,
    subtreeHandleIds: isUpdatePlatformInfo
      ? null
      : collectMainThreadRefSubtreeHandleIds(child) ?? [],
  };
}

export function collectElementTemplateSubtreeHandleIds(
  root: BackgroundElementTemplateInstance,
): number[] {
  const handles: number[] = [];
  collectElementTemplateSubtreeHandleIdsImpl(root, handles);
  return handles;
}

export function collectMainThreadRefSubtreeHandleIds(
  root: BackgroundElementTemplateInstance,
): number[] | null {
  return collectMainThreadRefSubtreeHandleIdsImpl(root, null);
}

function collectMainThreadRefSubtreeHandleIdsImpl(
  instance: BackgroundElementTemplateInstance,
  handles: number[] | null,
): number[] | null {
  if (hasMainThreadRefAttrSlot(instance.type)) {
    handles ??= [];
    handles.push(instance.instanceId);
  }

  // The List's own ref is collected above. Item refs follow their own
  // materialization and binding lifecycle.
  if (instance instanceof BackgroundListElementTemplateInstance) {
    return handles;
  }

  let child = instance.firstChild;
  while (child) {
    handles = collectMainThreadRefSubtreeHandleIdsImpl(child, handles);
    child = child.nextSibling;
  }
  return handles;
}

function collectElementTemplateSubtreeHandleIdsImpl(
  instance: BackgroundElementTemplateInstance,
  handles: number[],
): void {
  if (instance.instanceId !== ELEMENT_TEMPLATE_PAGE_HANDLE_ID) {
    handles.push(instance.instanceId);
  }
  let child = instance.firstChild;
  while (child) {
    collectElementTemplateSubtreeHandleIdsImpl(child, handles);
    child = child.nextSibling;
  }
}
