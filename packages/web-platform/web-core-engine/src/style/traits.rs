// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Stylo DOM traits implemented directly on the one-word `&Node` handle.
//!
//! The only `unsafe` here is in the signatures Stylo's `TElement` mandates
//! (`ensure_data` and friends are declared `unsafe fn` upstream); every
//! implementation body is safe code.
#![expect(
  unsafe_code,
  reason = "unsafe fn signatures mandated by Stylo's TElement contract; all bodies are safe"
)]

use std::sync::OnceLock;
use std::sync::atomic::Ordering;

use app_units::Au;
use euclid::default::Size2D;
use selectors::attr::{
  AttrSelectorOperation, AttrSelectorOperator, CaseSensitivity, NamespaceConstraint,
};
use selectors::bloom::{BLOOM_HASH_MASK, BloomFilter};
use selectors::matching::{ElementSelectorFlags, VisitedHandlingMode};
use selectors::sink::Push;
use selectors::{Element, OpaqueElement};
use stylo::applicable_declarations::ApplicableDeclarationBlock;
use stylo::context::{QuirksMode, SharedStyleContext};
use stylo::data::{ElementDataMut, ElementDataRef, ElementDataWrapper};
use stylo::dom::{LayoutIterator, NodeInfo, OpaqueNode, TDocument, TElement, TNode, TShadowRoot};
use stylo::properties::PropertyDeclarationBlock;
use stylo::rule_tree::{CascadeLevel, CascadeOrigin, StyleSourceBorrow};
use stylo::selector_parser::{AttrValue, Lang, NonTSPseudoClass, PseudoElement, SelectorImpl};
use stylo::servo::animation::AnimationSetKey;
use stylo::servo_arc::{Arc, ArcBorrow};
use stylo::shared_lock::{Locked, SharedRwLock};
use stylo::stylesheets::layer_rule::LayerOrder;
use stylo::stylist::CascadeData;
use stylo::values::computed::Display;
use stylo::values::{AtomIdent, AtomString};
use stylo::{CaseSensitivityExt, LocalName, Namespace};
use stylo_atoms::Atom;
use stylo_dom::ElementState;

use crate::tree::node::{AttrText, CLASS, ChildrenIter, Node, STYLE};

fn element_namespace() -> &'static <SelectorImpl as selectors::SelectorImpl>::BorrowedNamespaceUrl {
  static HTML: OnceLock<Namespace> = OnceLock::new();
  &HTML.get_or_init(|| Namespace::from(HTML_NAMESPACE)).0
}

const HTML_NAMESPACE: &str = "http://www.w3.org/1999/xhtml";

fn animation_key(node: &Node, pseudo_element: Option<PseudoElement>) -> Option<AnimationSetKey> {
  node
    .may_have_animations()
    .then(|| AnimationSetKey::new(OpaqueNode(node.id().arena_key()), pseudo_element))
}

impl NodeInfo for &Node {
  fn is_element(&self) -> bool {
    Node::is_element(self)
  }

  fn is_text_node(&self) -> bool {
    Node::is_text_node(self)
  }
}

impl<'a> TNode for &'a Node {
  type ConcreteElement = &'a Node;
  type ConcreteDocument = &'a Node;
  type ConcreteShadowRoot = &'a Node;

  fn parent_node(&self) -> Option<Self> {
    Node::parent(self)
  }

  fn first_child(&self) -> Option<Self> {
    Node::first_child(self)
  }

  fn last_child(&self) -> Option<Self> {
    Node::last_child(self)
  }

  fn prev_sibling(&self) -> Option<Self> {
    Node::previous_sibling(self)
  }

  fn next_sibling(&self) -> Option<Self> {
    Node::next_sibling(self)
  }

  fn owner_doc(&self) -> Self::ConcreteDocument {
    Node::owner_document(self)
  }

  fn is_in_document(&self) -> bool {
    let mut current = *self;
    loop {
      if current.is_document() {
        return true;
      }
      let Some(parent) = Node::parent(current) else {
        return false;
      };
      current = parent;
    }
  }

  fn as_element(&self) -> Option<Self::ConcreteElement> {
    Node::is_element(self).then_some(*self)
  }

  fn as_document(&self) -> Option<Self::ConcreteDocument> {
    Node::is_document(self).then_some(*self)
  }

  fn as_shadow_root(&self) -> Option<Self::ConcreteShadowRoot> {
    Node::is_shadow_root(self).then_some(*self)
  }

  fn opaque(&self) -> OpaqueNode {
    OpaqueNode(Node::id(self).arena_key())
  }

  fn debug_id(self) -> usize {
    Node::id(self).arena_key()
  }

  fn traversal_parent(&self) -> Option<Self::ConcreteElement> {
    let parent = Node::flat_parent(self)?;
    parent.is_element().then_some(parent)
  }
}

impl<'a> TDocument for &'a Node {
  type ConcreteNode = &'a Node;

  fn as_node(&self) -> Self::ConcreteNode {
    debug_assert!(Node::is_document(self));
    *self
  }

  fn is_html_document(&self) -> bool {
    true
  }

  fn quirks_mode(&self) -> QuirksMode {
    QuirksMode::NoQuirks
  }

  fn shared_lock(&self) -> &SharedRwLock {
    debug_assert!(Node::is_document(self));
    self.document_lock()
  }
}

impl<'a> TShadowRoot for &'a Node {
  type ConcreteNode = &'a Node;

  fn as_node(&self) -> Self::ConcreteNode {
    debug_assert!(Node::is_shadow_root(self));
    *self
  }

  fn host(&self) -> <Self::ConcreteNode as TNode>::ConcreteElement {
    let host = self
      .shadow_host_id()
      .expect("TShadowRoot methods are only called on shadow roots");
    self
      .arenas()
      .get(host)
      .expect("a shadow root never outlives its host")
  }

  fn style_data<'b>(&self) -> Option<&'b CascadeData>
  where
    Self: 'b,
  {
    Some(&self.shadow_data()?.styles.data)
  }
}

impl<'a> TElement for &'a Node {
  type ConcreteNode = &'a Node;
  type TraversalChildrenIterator = ChildrenIter<'a>;

  fn as_node(&self) -> Self::ConcreteNode {
    *self
  }

  fn traversal_children(&self) -> LayoutIterator<Self::TraversalChildrenIterator> {
    LayoutIterator(Node::flat_children_iter(self))
  }

  fn inheritance_parent(&self) -> Option<Self> {
    TNode::traversal_parent(self)
  }

  fn is_html_element(&self) -> bool {
    Node::is_element(self)
  }

  fn is_mathml_element(&self) -> bool {
    false
  }

  fn is_svg_element(&self) -> bool {
    false
  }

  fn style_attribute(&self) -> Option<ArcBorrow<'_, Locked<PropertyDeclarationBlock>>> {
    self.parsed_inline_style.as_ref().map(Arc::borrow_arc)
  }

  fn animation_rule(
    &self,
    context: &SharedStyleContext,
  ) -> Option<Arc<Locked<PropertyDeclarationBlock>>> {
    let key = animation_key(self, None)?;
    let values = context.animations.sets.read().get(&key).and_then(|set| {
      set.get_value_map_for_active_animations(context.current_time_for_animations)
    })?;
    Some(Arc::new(self.document_lock().wrap(
      PropertyDeclarationBlock::from_animation_value_map(&values),
    )))
  }

  fn transition_rule(
    &self,
    context: &SharedStyleContext,
  ) -> Option<Arc<Locked<PropertyDeclarationBlock>>> {
    context.animations.get_transition_declarations(
      &animation_key(self, None)?,
      context.current_time_for_animations,
      self.document_lock(),
    )
  }

  fn state(&self) -> ElementState {
    self.element_state
  }

  fn has_part_attr(&self) -> bool {
    Node::has_part_attr(self)
  }

  fn implemented_pseudo_element(&self) -> Option<PseudoElement> {
    Node::implemented_pseudo_element(self)
  }

  fn exports_any_part(&self) -> bool {
    Node::exports_any_part(self)
  }

  fn id(&self) -> Option<&Atom> {
    self.id_attribute.as_ref()
  }

  fn each_class<F>(&self, mut callback: F)
  where
    F: FnMut(&AtomIdent),
  {
    for class in &self.classes {
      callback(AtomIdent::cast(class));
    }
  }

  fn each_custom_state<F>(&self, _callback: F)
  where
    F: FnMut(&AtomIdent),
  {
  }

  fn each_part<F>(&self, mut callback: F)
  where
    F: FnMut(&AtomIdent),
  {
    for part in Node::part_names(self) {
      callback(&AtomIdent::new(Atom::from(part)));
    }
  }

  fn each_exported_part<F>(&self, name: &AtomIdent, mut callback: F)
  where
    F: FnMut(&AtomIdent),
  {
    Node::each_exported_part(self, name.0.as_ref(), |exported| {
      callback(&AtomIdent::new(Atom::from(exported)));
    });
  }

  fn each_attr_name<F>(&self, mut callback: F)
  where
    F: FnMut(&LocalName),
  {
    for attr in &self.attrs {
      callback(&attr.local_name);
    }
  }

  fn has_dirty_descendants(&self) -> bool {
    Node::has_dirty_descendants(self)
  }

  fn has_snapshot(&self) -> bool {
    self.snapshot_present()
  }

  fn handled_snapshot(&self) -> bool {
    self.snapshot_handled()
  }

  unsafe fn set_handled_snapshot(&self) {
    self.set_snapshot_handled();
  }

  unsafe fn set_dirty_descendants(&self) {
    self.set_dirty_descendants_bit(true);
  }

  unsafe fn unset_dirty_descendants(&self) {
    self.set_dirty_descendants_bit(false);
  }

  fn store_children_to_process(&self, _: isize) {
    debug_assert!(false, "needs_postorder_traversal() is false");
  }

  fn did_process_child(&self) -> isize {
    debug_assert!(false, "needs_postorder_traversal() is false");
    0
  }

  unsafe fn ensure_data(&self) -> ElementDataMut<'_> {
    debug_assert!(
      self.in_flush(),
      "TElement::ensure_data called outside a style traversal"
    );
    self.ensure_style_data().borrow_mut()
  }

  unsafe fn clear_data(&self) {
    debug_assert!(
      self.in_flush(),
      "TElement::clear_data called outside a style traversal"
    );
    self.clear_style_data();
    self
      .styling_data()
      .selector_flags
      .store(0, Ordering::Relaxed);
  }

  fn has_data(&self) -> bool {
    Node::has_style_data(self)
  }

  fn borrow_data(&self) -> Option<ElementDataRef<'_>> {
    self.style_data_wrapper().map(ElementDataWrapper::borrow)
  }

  fn mutate_data(&self) -> Option<ElementDataMut<'_>> {
    self
      .style_data_wrapper()
      .map(ElementDataWrapper::borrow_mut)
  }

  fn skip_item_display_fixup(&self) -> bool {
    false
  }

  fn may_have_animations(&self) -> bool {
    Node::may_have_animations(self)
  }

  fn set_may_have_animations(&self) {
    Node::set_may_have_animations(self, true);
  }

  fn has_animations(&self, context: &SharedStyleContext) -> bool {
    let Some(key) = animation_key(self, None) else {
      return false;
    };
    context.animations.has_active_animations(&key)
      || context.animations.has_active_transitions(&key)
  }

  fn has_css_animations(
    &self,
    context: &SharedStyleContext,
    pseudo_element: Option<PseudoElement>,
  ) -> bool {
    let Some(key) = animation_key(self, pseudo_element) else {
      return false;
    };
    context.animations.has_active_animations(&key)
  }

  fn has_css_transitions(
    &self,
    context: &SharedStyleContext,
    pseudo_element: Option<PseudoElement>,
  ) -> bool {
    let Some(key) = animation_key(self, pseudo_element) else {
      return false;
    };
    context.animations.has_active_transitions(&key)
  }

  fn has_animation_only_dirty_descendants(&self) -> bool {
    Node::has_animation_dirty_descendants(self)
  }

  unsafe fn set_animation_only_dirty_descendants(&self) {
    self.set_animation_dirty_descendants_bit(true);
  }

  unsafe fn unset_animation_only_dirty_descendants(&self) {
    self.set_animation_dirty_descendants_bit(false);
  }

  fn shadow_root(&self) -> Option<&'a Node> {
    let root = self.shadow_root_id()?;
    Some(
      self
        .arenas()
        .get(root)
        .expect("a host's shadow root outlives the host"),
    )
  }

  fn containing_shadow(&self) -> Option<&'a Node> {
    Node::containing_shadow_root(self)
  }

  fn lang_attr(&self) -> Option<AttrValue> {
    None
  }

  fn match_element_lang(&self, _override_lang: Option<Option<AttrValue>>, _value: &Lang) -> bool {
    false
  }

  fn is_html_document_body_element(&self) -> bool {
    false
  }

  fn synthesize_presentational_hints_for_legacy_attributes<'b, V>(
    &self,
    _visited_handling: VisitedHandlingMode,
    hints: &mut V,
  ) where
    V: Push<ApplicableDeclarationBlock<'b>>,
    Self: 'b,
  {
    let node: &'a Node = self;
    if let Some(block) = &node.presentational_hints {
      hints.push(ApplicableDeclarationBlock::from_declarations(
        StyleSourceBorrow::from_declarations(block.borrow_arc()),
        CascadeLevel::new(CascadeOrigin::PresHints),
        LayerOrder::root(),
      ));
    }
  }

  fn local_name(&self) -> &<SelectorImpl as selectors::SelectorImpl>::BorrowedLocalName {
    &self
      .local_name
      .as_ref()
      .expect("TElement::local_name called for a text node")
      .0
  }

  fn namespace(&self) -> &<SelectorImpl as selectors::SelectorImpl>::BorrowedNamespaceUrl {
    element_namespace()
  }

  fn query_container_size(&self, _display: &Display) -> Size2D<Option<Au>> {
    let size = Node::arenas(self).committed_box(Node::id(self)).container;
    Size2D::new(
      size.width.map(Au::from_f32_px),
      size.height.map(Au::from_f32_px),
    )
  }

  fn has_selector_flags(&self, flags: ElementSelectorFlags) -> bool {
    self.selector_flags().contains(flags)
  }

  fn relative_selector_search_direction(&self) -> ElementSelectorFlags {
    ElementSelectorFlags::empty()
  }

  fn get_attr(&self, attr: &LocalName, _namespace: &Namespace) -> Option<String> {
    self.attr_local_name(attr).map(std::borrow::Cow::into_owned)
  }
}

impl Element for &Node {
  type Impl = SelectorImpl;

  fn opaque(&self) -> OpaqueElement {
    OpaqueElement::new(*self)
  }

  fn parent_element(&self) -> Option<Self> {
    Node::parent(self).filter(|parent| Node::is_element(parent))
  }

  fn parent_node_is_shadow_root(&self) -> bool {
    Node::parent(self).is_some_and(Node::is_shadow_root)
  }

  fn containing_shadow_host(&self) -> Option<Self> {
    Some(TShadowRoot::host(&Node::containing_shadow_root(self)?))
  }

  fn is_pseudo_element(&self) -> bool {
    Node::implemented_pseudo_element(self).is_some()
  }

  fn pseudo_element_originating_element(&self) -> Option<Self> {
    debug_assert!(self.is_pseudo_element());
    Element::containing_shadow_host(self)
  }

  fn prev_sibling_element(&self) -> Option<Self> {
    let mut sibling = Node::previous_sibling(self);
    while let Some(node) = sibling {
      if node.is_element() {
        return Some(node);
      }
      sibling = Node::previous_sibling(node);
    }
    None
  }

  fn next_sibling_element(&self) -> Option<Self> {
    let mut sibling = Node::next_sibling(self);
    while let Some(node) = sibling {
      if node.is_element() {
        return Some(node);
      }
      sibling = Node::next_sibling(node);
    }
    None
  }

  fn first_element_child(&self) -> Option<Self> {
    let mut child = Node::first_child(self);
    while let Some(node) = child {
      if node.is_element() {
        return Some(node);
      }
      child = Node::next_sibling(node);
    }
    None
  }

  fn is_html_element_in_html_document(&self) -> bool {
    Node::is_element(self)
  }

  fn has_local_name(
    &self,
    local_name: &<Self::Impl as selectors::SelectorImpl>::BorrowedLocalName,
  ) -> bool {
    self
      .local_name
      .as_ref()
      .is_some_and(|name| name.0 == *local_name)
  }

  fn has_namespace(
    &self,
    ns: &<Self::Impl as selectors::SelectorImpl>::BorrowedNamespaceUrl,
  ) -> bool {
    self.is_element() && *ns == *element_namespace()
  }

  fn is_same_type(&self, other: &Self) -> bool {
    self.is_element() && other.is_element() && self.local_name == other.local_name
  }

  fn attr_matches(
    &self,
    _ns: &NamespaceConstraint<&Namespace>,
    local_name: &LocalName,
    operation: &AttrSelectorOperation<&AtomString>,
  ) -> bool {
    let Some(attr_value) = self.find_attr(local_name) else {
      return false;
    };
    if matches!(operation, AttrSelectorOperation::Exists) {
      return true;
    }
    if attr_value.is_empty() && (*local_name == *CLASS || *local_name == *STYLE) {
      let text = self.attribute_text(local_name, attr_value.as_str());
      return operation.eval_str(&text);
    }
    match operation {
      AttrSelectorOperation::Exists => unreachable!("handled above"),
      AttrSelectorOperation::WithValue {
        operator: AttrSelectorOperator::Equal,
        case_sensitivity: CaseSensitivity::CaseSensitive,
        value,
      } => match attr_value {
        AttrText::Interned(atom) => *atom == value.0,
        AttrText::Owned(stored) => stored.as_ref() == &*value.0,
      },
      AttrSelectorOperation::WithValue { .. } => operation.eval_str(attr_value.as_str()),
    }
  }

  fn match_non_ts_pseudo_class(
    &self,
    pc: &NonTSPseudoClass,
    _context: &mut selectors::context::MatchingContext<Self::Impl>,
  ) -> bool {
    match pc {
      NonTSPseudoClass::Hover
      | NonTSPseudoClass::Active
      | NonTSPseudoClass::Focus
      | NonTSPseudoClass::Defined
      | NonTSPseudoClass::Modal
      | NonTSPseudoClass::Open
      | NonTSPseudoClass::PopoverOpen => self.element_state.contains(pc.state_flag()),
      _ => false,
    }
  }

  fn match_pseudo_element(
    &self,
    pe: &PseudoElement,
    _context: &mut selectors::context::MatchingContext<Self::Impl>,
  ) -> bool {
    Node::implemented_pseudo_element(self).as_ref() == Some(pe)
  }

  fn apply_selector_flags(&self, flags: ElementSelectorFlags) {
    let self_flags = flags.for_self();
    if !self_flags.is_empty() {
      self
        .styling_data()
        .selector_flags
        .fetch_or(self_flags.bits(), Ordering::Relaxed);
    }
    let parent_flags = flags.for_parent();
    if !parent_flags.is_empty()
      && let Some(parent) = Node::parent(self)
    {
      parent
        .styling_data()
        .selector_flags
        .fetch_or(parent_flags.bits(), Ordering::Relaxed);
    }
  }

  fn is_link(&self) -> bool {
    false
  }

  fn is_html_slot_element(&self) -> bool {
    Node::is_slot(self)
  }

  fn assigned_slot(&self) -> Option<Self> {
    let slot = self.assigned_slot_id()?;
    Some(
      self
        .arenas()
        .get(slot)
        .expect("an assignment is cleared before its slot is removed"),
    )
  }

  fn has_id(&self, id: &AtomIdent, case_sensitivity: CaseSensitivity) -> bool {
    self
      .id_attribute
      .as_ref()
      .is_some_and(|my_id| case_sensitivity.eq_atom(my_id, id))
  }

  fn has_class(&self, name: &AtomIdent, case_sensitivity: CaseSensitivity) -> bool {
    self
      .classes
      .iter()
      .any(|class| case_sensitivity.eq_atom(class, name))
  }

  fn has_custom_state(&self, _name: &AtomIdent) -> bool {
    false
  }

  fn imported_part(&self, name: &AtomIdent) -> Option<AtomIdent> {
    Node::imported_part(self, name.0.as_ref()).map(|inner| AtomIdent::new(Atom::from(inner)))
  }

  fn is_part(&self, name: &AtomIdent) -> bool {
    Node::is_part(self, name.0.as_ref())
  }

  fn is_empty(&self) -> bool {
    self.is_element() && self.is_empty_element()
  }

  fn is_root(&self) -> bool {
    Node::parent(self).is_some_and(Node::is_document)
  }

  fn add_element_unique_hashes(&self, filter: &mut BloomFilter) -> bool {
    if !self.is_element() {
      return false;
    }
    stylo::bloom::each_relevant_element_hash(*self, |hash| {
      filter.insert_hash(hash & BLOOM_HASH_MASK);
    });
    true
  }
}
