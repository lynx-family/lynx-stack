use once_cell::sync::Lazy;
use serde::Deserialize;
use std::{cell::RefCell, collections::HashMap, rc::Rc};
use swc_core::{
  common::{
    comments::{CommentKind, Comments},
    errors::HANDLER,
    sync::Lrc,
    util::take::Take,
    Mark, SourceMap, Span, Spanned, SyntaxContext, DUMMY_SP,
  },
  ecma::{
    ast::*,
    utils::{prepend_stmt, private_ident},
    visit::{VisitMut, VisitMutWith},
  },
  quote,
};

mod asset;
mod attr_name;
mod extractor;
mod host_lowering;
mod lowering;
mod template_attribute;
mod template_definition;
mod template_identity;
mod template_slot;

pub use self::asset::ElementTemplateAsset;
use self::attr_name::AttrName;
use self::extractor::{
  DynamicAttributePart, ElementTemplateExtractor, ExtractedTemplateParts, ListItemPlatformEntry,
};
use self::lowering::LoweredRuntimeJsx;
use self::template_attribute::template_attribute_descriptor_key;
use self::template_identity::{
  template_identity_from_compiled_template, TemplateIdentityCollisionGuard,
};
use self::template_slot::ET_SLOT_PLACEHOLDER_TAG;

pub type ElementTemplateTransformerConfig = JSXTransformerConfig;
pub type ElementTemplateTransformer<C> = JSXTransformer<C>;
type RuntimeIdInitializer = Box<dyn FnOnce() -> Expr>;

#[cfg(feature = "napi")]
pub mod napi;

use swc_plugins_shared::{
  jsx_helpers::{jsx_attr_value, jsx_children_to_expr, jsx_is_list_item, jsx_name},
  target::TransformTarget,
  transform_mode::TransformMode,
};

pub fn i32_to_expr(i: &i32) -> Expr {
  Expr::Lit(Lit::Num(Number {
    span: DUMMY_SP,
    value: *i as f64,
    raw: None,
  }))
}

fn lazy_runtime_id(init: impl FnOnce() -> Expr + 'static) -> Lazy<Expr, RuntimeIdInitializer> {
  Lazy::new(Box::new(init))
}

fn jsx_expr_attr(name: &str, expr: Expr) -> JSXAttrOrSpread {
  JSXAttrOrSpread::JSXAttr(JSXAttr {
    span: DUMMY_SP,
    name: JSXAttrName::Ident(IdentName::new(name.into(), DUMMY_SP)),
    value: Some(JSXAttrValue::JSXExprContainer(JSXExprContainer {
      span: DUMMY_SP,
      expr: JSXExpr::Expr(Box::new(expr)),
    })),
  })
}

fn jsx_attr_to_template_object_prop(attr: &JSXAttr) -> PropOrSpread {
  let key = template_attribute_descriptor_key(&attr.name);
  PropOrSpread::Prop(Box::new(Prop::KeyValue(KeyValueProp {
    key: PropName::Str(Str {
      span: attr.span,
      raw: None,
      value: key.into(),
    }),
    value: jsx_attr_value(attr.value.clone()),
  })))
}

fn empty_array_expr() -> Expr {
  Expr::Array(ArrayLit {
    span: DUMMY_SP,
    elems: vec![],
  })
}

fn typed_host_attributes_expr(attrs: Vec<JSXAttrOrSpread>) -> (Vec<JSXAttrOrSpread>, Expr) {
  let mut passthrough_attrs = vec![];
  let mut object_props = vec![];

  for attr in attrs {
    match attr {
      JSXAttrOrSpread::JSXAttr(attr) if matches!(&attr.name, JSXAttrName::Ident(name) if name.sym.as_ref() == "key") =>
      {
        passthrough_attrs.push(JSXAttrOrSpread::JSXAttr(attr));
      }
      JSXAttrOrSpread::JSXAttr(attr) => object_props.push(jsx_attr_to_template_object_prop(&attr)),
      JSXAttrOrSpread::SpreadElement(spread) => object_props.push(PropOrSpread::Spread(spread)),
      #[cfg(swc_ast_unknown)]
      _ => panic!("unknown node"),
    }
  }

  (
    passthrough_attrs,
    Expr::Object(ObjectLit {
      span: DUMMY_SP,
      props: object_props,
    }),
  )
}

fn computed_member_index_expr(obj: Ident, slot_index: i32) -> Expr {
  Expr::Member(MemberExpr {
    span: DUMMY_SP,
    obj: Box::new(Expr::Ident(obj)),
    prop: MemberProp::Computed(ComputedPropName {
      span: DUMMY_SP,
      expr: Box::new(i32_to_expr(&slot_index)),
    }),
  })
}

fn list_item_platform_info_expr_from_entries(
  entries: Vec<ListItemPlatformEntry>,
  shared_attrs_ident: Option<&Ident>,
) -> Expr {
  let props = entries
    .into_iter()
    .map(|entry| match entry {
      ListItemPlatformEntry::StaticAttr { key, value } => {
        PropOrSpread::Prop(Box::new(Prop::KeyValue(KeyValueProp {
          key: PropName::Str(Str {
            span: DUMMY_SP,
            raw: None,
            value: key.into(),
          }),
          value,
        })))
      }
      ListItemPlatformEntry::DynamicAttr { key, slot_index } => {
        let attrs_ident = shared_attrs_ident
          .expect("dynamic list-item platform attr must share attributeSlots binding");
        PropOrSpread::Prop(Box::new(Prop::KeyValue(KeyValueProp {
          key: PropName::Str(Str {
            span: DUMMY_SP,
            raw: None,
            value: key.into(),
          }),
          value: Box::new(computed_member_index_expr(attrs_ident.clone(), slot_index)),
        })))
      }
      ListItemPlatformEntry::Spread { slot_index } => {
        let attrs_ident = shared_attrs_ident
          .expect("list-item spread platform info must share attributeSlots binding");
        PropOrSpread::Spread(SpreadElement {
          dot3_token: DUMMY_SP,
          expr: Box::new(computed_member_index_expr(attrs_ident.clone(), slot_index)),
        })
      }
    })
    .collect();

  Expr::Object(ObjectLit {
    span: DUMMY_SP,
    props,
  })
}

fn wrap_single_eval_list_item(span: Span, mut jsx_element: JSXElement, attrs_ident: Ident) -> Expr {
  let mut params: Vec<Pat> = vec![];
  let mut args: Vec<Expr> = vec![];

  for attr_or_spread in &mut jsx_element.opening.attrs {
    let JSXAttrOrSpread::JSXAttr(attr) = attr_or_spread else {
      continue;
    };
    let JSXAttrName::Ident(name) = &attr.name else {
      continue;
    };
    let attr_name = name.sym.as_ref();
    if attr_name == "__listItemPlatformInfo" {
      continue;
    }
    if matches!(
      attr.value,
      Some(JSXAttrValue::JSXElement(_) | JSXAttrValue::JSXFragment(_))
    ) {
      let value = attr.value.take();
      attr.value = Some(JSXAttrValue::JSXExprContainer(JSXExprContainer {
        span: DUMMY_SP,
        expr: JSXExpr::Expr(jsx_attr_value(value)),
      }));
    }
    let Some(JSXAttrValue::JSXExprContainer(JSXExprContainer {
      expr: JSXExpr::Expr(expr),
      ..
    })) = &mut attr.value
    else {
      continue;
    };

    let param_ident = if attr_name == "attributeSlots" {
      attrs_ident.clone()
    } else if attr_name == "key" {
      private_ident!("_et_key")
    } else if attr_name == "slotChildren" {
      private_ident!("_et_children")
    } else {
      private_ident!(format!("_et_child_{}", attr_name.trim_start_matches('$')))
    };
    let original_expr = std::mem::replace(&mut **expr, Expr::Ident(param_ident.clone()));
    params.push(Pat::Ident(param_ident.into()));
    args.push(original_expr);
  }

  Expr::Call(CallExpr {
    span,
    ctxt: Default::default(),
    callee: Callee::Expr(Box::new(Expr::Paren(ParenExpr {
      span: DUMMY_SP,
      expr: Box::new(Expr::Arrow(ArrowExpr {
        span: DUMMY_SP,
        ctxt: Default::default(),
        params,
        body: Box::new(ArrowFunctionBody::Expr(Box::new(Expr::JSXElement(
          Box::new(jsx_element),
        )))),
        is_async: false,
        is_generator: false,
        type_params: None,
        return_type: None,
      })),
    }))),
    args: args
      .into_iter()
      .map(|expr| ExprOrSpread {
        spread: None,
        expr: Box::new(expr),
      })
      .collect(),
    type_args: None,
  })
}

fn internal_runtime_pkg(runtime_pkg: &str) -> String {
  const INTERNAL_SUFFIXES: &[&str] = &[
    "/internal",
    "/internal.ts",
    "/internal.js",
    "/internal.mjs",
    "/internal.cjs",
  ];
  if INTERNAL_SUFFIXES
    .iter()
    .any(|suffix| runtime_pkg.ends_with(suffix))
  {
    runtime_pkg.to_string()
  } else {
    format!("{runtime_pkg}/internal")
  }
}

/// @internal
#[derive(Deserialize, PartialEq, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct JSXTransformerConfig {
  /// @internal
  pub preserve_jsx: bool,
  /// @internal
  pub runtime_pkg: String,
  /// @internal
  pub jsx_import_source: Option<String>,
  /// @internal
  pub filename: String,
  /// @internal
  pub target: TransformTarget,
  pub is_dynamic_component: Option<bool>,
  /// @internal
  #[serde(default)]
  pub is_external_bundle: Option<bool>,
}

impl Default for JSXTransformerConfig {
  fn default() -> Self {
    Self {
      preserve_jsx: false,
      // Keep the authored runtime package stable. rspeedy aliases
      // `@lynx-js/react` to the ET entry when Element Template is enabled.
      runtime_pkg: "@lynx-js/react".into(),
      jsx_import_source: Some("@lynx-js/react".into()),
      filename: Default::default(),
      target: TransformTarget::LEPUS,
      is_dynamic_component: Some(false),
      is_external_bundle: Some(false),
    }
  }
}

pub struct JSXTransformer<C>
where
  C: Comments + Clone,
{
  // react_transformer: Box<dyn Fold>,
  cfg: JSXTransformerConfig,
  pub content_hash: String,
  runtime_id: Lazy<Expr, RuntimeIdInitializer>,
  internal_runtime_id: Lazy<Expr, RuntimeIdInitializer>,
  pub element_templates: Option<Rc<RefCell<Vec<ElementTemplateAsset>>>>,
  template_idents_by_canonical_content: HashMap<String, Ident>,
  attr_plan_signatures_by_canonical_content: HashMap<String, String>,
  template_identity_collision_guard: TemplateIdentityCollisionGuard,
  current_template_defs: Vec<ModuleItem>,
  bundle_ident: Option<Ident>,
  attr_plan_entries: Vec<(String, String)>,
  host_identities: HashMap<Id, (String, bool)>,
  comments: Option<C>,
  css_id_value: Option<f64>,
}

impl<C> JSXTransformer<C>
where
  C: Comments + Clone,
{
  pub fn with_content_hash(mut self, content_hash: String) -> Self {
    self.content_hash = content_hash;
    self
  }

  pub fn new(
    cfg: JSXTransformerConfig,
    comments: Option<C>,
    mode: TransformMode,
    source_map: Option<Lrc<SourceMap>>,
  ) -> Self {
    Self::new_with_element_templates(cfg, comments, mode, source_map, None)
  }

  pub fn new_with_element_templates(
    cfg: JSXTransformerConfig,
    comments: Option<C>,
    _mode: TransformMode,
    _source_map: Option<Lrc<SourceMap>>,
    element_templates: Option<Rc<RefCell<Vec<ElementTemplateAsset>>>>,
  ) -> Self {
    JSXTransformer {
      content_hash: "test".into(),
      // All modes bind the runtimes via the imports prepended in
      // `visit_mut_module` (see the ident-gated `prepend_stmt` calls).
      runtime_id: lazy_runtime_id(|| Expr::Ident(private_ident!("ReactLynx"))),
      internal_runtime_id: lazy_runtime_id(|| Expr::Ident(private_ident!("ReactLynxInternal"))),
      element_templates,
      cfg,
      template_idents_by_canonical_content: HashMap::new(),
      attr_plan_signatures_by_canonical_content: HashMap::new(),
      template_identity_collision_guard: TemplateIdentityCollisionGuard::default(),
      current_template_defs: vec![],
      bundle_ident: None,
      attr_plan_entries: vec![],
      host_identities: HashMap::new(),
      comments,
      css_id_value: None,
    }
  }

  fn ensure_bundle_ident(&mut self) -> Ident {
    if let Some(ident) = &self.bundle_ident {
      return ident.clone();
    }
    let ident = private_ident!("_et_bundle");
    self.bundle_ident = Some(ident.clone());
    ident
  }

  fn parse_directives(&mut self, span: Span) {
    self.comments.with_leading(span.lo, |comments| {
      for cmt in comments {
        if cmt.kind != CommentKind::Block {
          continue;
        }
        for line in cmt.text.lines() {
          let mut line = line.trim();
          if line.starts_with('*') {
            line = line[1..].trim();
          }

          if !line.starts_with("@jsx") {
            continue;
          }

          let mut words = line.split_whitespace();
          while let Some(pragma) = words.next() {
            let Some(value) = words.next() else {
              continue;
            };
            if pragma != "@jsxCSSId" {
              continue;
            }
            match value.parse::<f64>() {
              Ok(css_id) if css_id.is_finite() => {
                self.css_id_value = Some(css_id);
              }
              Ok(_) | Err(_) => {
                HANDLER.with(|handler| {
                  handler
                    .struct_span_err(
                      span,
                      &format!("@jsxCSSId must be a finite number, got `{value}`"),
                    )
                    .emit()
                });
              }
            }
          }
        }
      }
    });
  }

  fn lower_typed_list_runtime_jsx(&mut self, node: &mut JSXElement) {
    node.visit_mut_children_with(self);

    let span = node.span();
    let opening_span = node.opening.span;
    let mut attrs = node.opening.attrs.take();
    if let Some(css_id) = self.css_id_value {
      attrs.push(jsx_expr_attr(
        "css-id",
        Expr::Lit(Lit::Num(Number {
          span: DUMMY_SP,
          value: css_id,
          raw: None,
        })),
      ));
    }
    let (mut rendered_attrs, attributes) = typed_host_attributes_expr(attrs);
    let list_children = if node.children.is_empty() {
      empty_array_expr()
    } else {
      jsx_children_to_expr(node.children.take())
    };

    rendered_attrs.push(jsx_expr_attr("attributes", attributes));
    rendered_attrs.push(jsx_expr_attr("$0", list_children));

    let name = JSXElementName::Ident(Ident::new(
      "list".into(),
      DUMMY_SP,
      SyntaxContext::default(),
    ));
    *node = JSXElement {
      span,
      opening: JSXOpeningElement {
        name,
        span: opening_span,
        attrs: rendered_attrs,
        self_closing: true,
        type_args: None,
      },
      children: vec![],
      closing: None,
    };
  }

  fn lower_authored_page_runtime_jsx(&mut self, node: &mut JSXElement) {
    node.visit_mut_children_with(self);

    let internal_runtime_ident = match self.internal_runtime_id.clone() {
      Expr::Ident(ident) => ident,
      _ => unreachable!("ET internal runtime must be bound through a namespace import"),
    };
    let (mut rendered_attrs, attributes) = typed_host_attributes_expr(node.opening.attrs.take());
    let page_children = if node.children.is_empty() {
      empty_array_expr()
    } else {
      jsx_children_to_expr(node.children.take())
    };
    rendered_attrs.push(jsx_expr_attr("attributes", attributes));
    rendered_attrs.push(jsx_expr_attr("$0", page_children));
    let page_helper_name = JSXElementName::JSXMemberExpr(JSXMemberExpr {
      obj: JSXObject::Ident(internal_runtime_ident),
      prop: IdentName::new("__ElementTemplatePage".into(), DUMMY_SP),
      span: node.opening.span,
    });
    node.opening.name = page_helper_name.clone();
    node.opening.attrs = rendered_attrs;
    if let Some(closing) = &mut node.closing {
      closing.name = page_helper_name;
    }
  }

  fn transform_jsx_element(&mut self, node: &mut JSXElement) -> Option<Expr> {
    match *jsx_name(node.opening.name.clone()) {
      Expr::Lit(lit) => {
        if let Lit::Str(s) = &lit {
          let tag = s.value.to_string_lossy();
          let tag_str = tag.as_ref();
          if tag_str == ET_SLOT_PLACEHOLDER_TAG {
            node.visit_mut_children_with(self);
            return None;
          }
          if tag_str == "list" {
            self.lower_typed_list_runtime_jsx(node);
            return None;
          }
          if tag_str == "page" {
            self.lower_authored_page_runtime_jsx(node);
            return None;
          }
          if tag_str == "component" {
            HANDLER.with(|handler| {
              handler
                .struct_span_err(
                  node.opening.name.span(),
                  &format!("<{tag_str} /> is not supported"),
                )
                .emit()
            });
            return None;
          }
        }
      }
      _ => {
        node.visit_mut_children_with(self);
        return None;
      }
    }
    let is_list_item = jsx_is_list_item(node);

    let target = self.cfg.target;
    let runtime_id = self.runtime_id.clone();
    let ExtractedTemplateParts {
      key,
      dynamic_attrs,
      dynamic_attr_slots,
      dynamic_children,
      has_static_timing_flag,
      list_item_platform_entries,
    } = {
      let has_css_id_value = self.css_id_value.is_some();
      let mut extractor = ElementTemplateExtractor::new(self, has_css_id_value, is_list_item);

      node.visit_mut_with(&mut extractor);
      extractor.into_extracted_template_parts()
    };

    #[derive(Clone, Copy)]
    enum AttrPlanAdapter {
      Event,
      MTEvent,
      Ref,
      MTRef,
      Gesture,
      Spread,
      TimingFlag,
    }

    let emit_static_timing_flag = target != TransformTarget::LEPUS && has_static_timing_flag;
    let attr_plan_slots = dynamic_attrs
      .iter()
      .filter_map(|dynamic_attr| match dynamic_attr {
        DynamicAttributePart::Attr {
          attr_name: AttrName::Event,
          slot_index,
          ..
        } => Some((*slot_index, AttrPlanAdapter::Event)),
        DynamicAttributePart::Attr {
          attr_name: AttrName::WorkletEvent,
          slot_index,
          ..
        } => Some((*slot_index, AttrPlanAdapter::MTEvent)),
        DynamicAttributePart::Attr {
          attr_name: AttrName::Ref,
          slot_index,
          ..
        } => Some((*slot_index, AttrPlanAdapter::Ref)),
        DynamicAttributePart::Attr {
          attr_name: AttrName::MTRef,
          slot_index,
          ..
        } => Some((*slot_index, AttrPlanAdapter::MTRef)),
        DynamicAttributePart::Attr {
          attr_name: AttrName::Gesture,
          slot_index,
          ..
        } => Some((*slot_index, AttrPlanAdapter::Gesture)),
        DynamicAttributePart::Attr {
          attr_name: AttrName::TimingFlag,
          slot_index,
          ..
        } if target != TransformTarget::LEPUS => Some((*slot_index, AttrPlanAdapter::TimingFlag)),
        DynamicAttributePart::Spread { slot_index, .. } => {
          Some((*slot_index, AttrPlanAdapter::Spread))
        }
        _ => None,
      })
      .collect::<Vec<_>>();
    let mut attr_plan_signature_parts = attr_plan_slots
      .iter()
      .map(|(slot_index, adapter)| {
        let adapter = match adapter {
          AttrPlanAdapter::Event => "event",
          AttrPlanAdapter::MTEvent => "mt-event",
          AttrPlanAdapter::Ref => "ref",
          AttrPlanAdapter::MTRef => "mt-ref",
          AttrPlanAdapter::Gesture => "gesture",
          AttrPlanAdapter::Spread => "spread",
          AttrPlanAdapter::TimingFlag => "timing-flag",
        };
        format!("{slot_index}:{adapter}")
      })
      .collect::<Vec<_>>();
    if emit_static_timing_flag {
      attr_plan_signature_parts.push("static-timing-flag".to_string());
    }
    let attr_plan_signature = attr_plan_signature_parts.join("|");

    let LoweredRuntimeJsx {
      attrs: rendered_attrs,
      children: rendered_children,
    } = self.lower_runtime_jsx(
      target,
      runtime_id.clone(),
      key,
      dynamic_attrs,
      dynamic_children,
    );
    let mut rendered_attrs = rendered_attrs;
    let mut single_eval_attrs_ident = None;
    if is_list_item {
      let needs_single_eval = list_item_platform_entries
        .iter()
        .any(|entry| !matches!(entry, ListItemPlatformEntry::StaticAttr { .. }));
      if needs_single_eval {
        single_eval_attrs_ident = Some(private_ident!("_et_attrs"));
      }
      let platform_info = list_item_platform_info_expr_from_entries(
        list_item_platform_entries,
        single_eval_attrs_ident.as_ref(),
      );
      rendered_attrs.push(jsx_expr_attr("__listItemPlatformInfo", platform_info));
    }

    let mut dynamic_attr_slot_cursor: usize = 0;
    let mut child_slot_index: i32 = 0;
    // Attribute slot indices come from ElementTemplateExtractor so runtime
    // values and Template Definition descriptors share one compile-time source.
    let template_expr = self.element_template_from_jsx_element(
      node,
      &dynamic_attr_slots,
      &mut dynamic_attr_slot_cursor,
      &mut child_slot_index,
    );
    assert_eq!(
      dynamic_attr_slot_cursor,
      dynamic_attr_slots.len(),
      "Template Definition must consume every ET attr slot produced by extractor"
    );
    let compiled_template = self.element_template_to_json(&template_expr);
    let template_identity = template_identity_from_compiled_template(&compiled_template);
    self
      .template_identity_collision_guard
      .register(&template_identity);

    if let Some(existing_signature) = self
      .attr_plan_signatures_by_canonical_content
      .get(&template_identity.canonical_content)
    {
      assert_eq!(
        existing_signature, &attr_plan_signature,
        "Interned ET Template Definition must keep one attr-plan shape for {}",
        template_identity.template_id
      );
    } else {
      self.attr_plan_signatures_by_canonical_content.insert(
        template_identity.canonical_content.clone(),
        attr_plan_signature,
      );
    }

    let mut is_new_template = false;
    let template_ident = match self
      .template_idents_by_canonical_content
      .get(&template_identity.canonical_content)
    {
      Some(template_ident) => template_ident.clone(),
      None => {
        is_new_template = true;
        let template_ident = Ident::new(
          template_identity.template_id.clone().into(),
          DUMMY_SP,
          SyntaxContext::default().apply_mark(Mark::fresh(Mark::root())),
        );
        self.template_idents_by_canonical_content.insert(
          template_identity.canonical_content.clone(),
          template_ident.clone(),
        );
        template_ident
      }
    };
    let template_uid = template_identity.template_id.clone();

    if is_new_template {
      let bundle_ident = self.ensure_bundle_ident();
      if target == TransformTarget::LEPUS {
        self.host_identities.insert(
          template_ident.to_id(),
          (template_uid.clone(), attr_plan_slots.is_empty()),
        );
      } else {
        let entry_template_uid = quote!(
          "`${$bundle}:${$template_uid}`" as Expr,
          bundle: Expr = Expr::Ident(bundle_ident),
          template_uid: Expr = Expr::Lit(Lit::Str(template_uid.clone().into())),
        );
        let entry_template_uid_def = ModuleItem::Stmt(quote!(
            r#"const $template_ident = $entry_template_uid"#
                as Stmt,
            template_ident = template_ident.clone(),
            entry_template_uid: Expr = entry_template_uid,
        ));
        self.current_template_defs.push(entry_template_uid_def);
      }
      if !attr_plan_slots.is_empty() || emit_static_timing_flag {
        let mut encoded = String::new();
        for (index, (slot_index, adapter)) in attr_plan_slots.iter().enumerate() {
          if index > 0 {
            encoded.push(',');
          }
          let code = match adapter {
            AttrPlanAdapter::Event => 'e',
            AttrPlanAdapter::MTEvent => 'm',
            AttrPlanAdapter::Ref => 'r',
            AttrPlanAdapter::MTRef => 'f',
            AttrPlanAdapter::Gesture => 'g',
            AttrPlanAdapter::Spread => 's',
            AttrPlanAdapter::TimingFlag => 't',
          };
          encoded.push(code);
          encoded.push_str(&slot_index.to_string());
        }
        if emit_static_timing_flag {
          if !encoded.is_empty() {
            encoded.push(',');
          }
          encoded.push('T');
        }
        self.attr_plan_entries.push((template_uid.clone(), encoded));
      }

      if let Some(element_templates) = &self.element_templates {
        element_templates.borrow_mut().push(ElementTemplateAsset {
          template_id: template_uid.clone(),
          compiled_template,
          source_file: self.cfg.filename.clone(),
        });
      }
    }

    let rendered_children_is_empty = rendered_children.is_empty();
    let span = node.span();
    let lowered_jsx = JSXElement {
      span,
      opening: JSXOpeningElement {
        name: JSXElementName::Ident(template_ident.clone()),
        span: node.span,
        attrs: rendered_attrs,
        self_closing: rendered_children_is_empty,
        type_args: None,
      },
      children: rendered_children,
      closing: if rendered_children_is_empty {
        None
      } else {
        Some(JSXClosingElement {
          name: JSXElementName::Ident(template_ident.clone()),
          span: DUMMY_SP,
        })
      },
    };

    if let Some(attrs_ident) = single_eval_attrs_ident {
      return Some(wrap_single_eval_list_item(span, lowered_jsx, attrs_ident));
    }

    *node = lowered_jsx;
    None
  }
}

impl<C> VisitMut for JSXTransformer<C>
where
  C: Comments + Clone,
{
  fn visit_mut_expr(&mut self, node: &mut Expr) {
    if let Expr::JSXElement(element) = node {
      if let Some(expr) = self.transform_jsx_element(element) {
        *node = expr;
      }
      return;
    }
    node.visit_mut_children_with(self);
  }

  fn visit_mut_jsx_attr_value(&mut self, node: &mut JSXAttrValue) {
    if let JSXAttrValue::JSXElement(element) = node {
      if let Some(expr) = self.transform_jsx_element(element) {
        *node = JSXAttrValue::JSXExprContainer(JSXExprContainer {
          span: DUMMY_SP,
          expr: JSXExpr::Expr(Box::new(expr)),
        });
      }
      return;
    }
    node.visit_mut_children_with(self);
  }

  fn visit_mut_jsx_element_child(&mut self, node: &mut JSXElementChild) {
    if let JSXElementChild::JSXElement(element) = node {
      if let Some(expr) = self.transform_jsx_element(element) {
        *node = JSXElementChild::JSXExprContainer(JSXExprContainer {
          span: DUMMY_SP,
          expr: JSXExpr::Expr(Box::new(expr)),
        });
      }
      return;
    }
    node.visit_mut_children_with(self);
  }

  fn visit_mut_jsx_element(&mut self, node: &mut JSXElement) {
    let replacement = self.transform_jsx_element(node);
    debug_assert!(
      replacement.is_none(),
      "single-eval <list-item> JSXElement must be transformed in an expression-capable position"
    );
  }

  fn visit_mut_module_items(&mut self, n: &mut Vec<ModuleItem>) {
    let mut new_items: Vec<ModuleItem> = vec![];
    for item in n.iter_mut() {
      item.visit_mut_with(self);
      new_items.extend(self.current_template_defs.take());
      new_items.push(item.take());
    }

    *n = new_items;
  }

  fn visit_mut_module(&mut self, n: &mut Module) {
    self.parse_directives(n.span);
    for item in &n.body {
      let span = item.span();
      self.parse_directives(span);
    }

    n.visit_mut_children_with(self);
    if !self.host_identities.is_empty() {
      let bundle_ident = self
        .bundle_ident
        .clone()
        .expect("bundle_ident must be initialized whenever host_identities is non-empty");
      n.visit_mut_with(&mut host_lowering::HostLowering {
        identities: &self.host_identities,
        bundle: bundle_ident,
        runtime: self.internal_runtime_id.clone(),
        comments: &self.comments,
      });
    }
    if let Some(bundle_ident) = self.bundle_ident.clone() {
      let bundle_expr = if matches!(self.cfg.is_external_bundle, Some(true))
        && !matches!(self.cfg.is_dynamic_component, Some(true))
      {
        quote!("\"__Card__\"" as Expr)
      } else {
        quote!("globDynamicComponentEntry" as Expr)
      };
      let mut preamble = vec![ModuleItem::Stmt(quote!(
        "const $bundle_ident = $bundle_expr" as Stmt,
        bundle_ident = bundle_ident.clone(),
        bundle_expr: Expr = bundle_expr,
      ))];
      if !self.attr_plan_entries.is_empty() {
        let internal_runtime_id = self.internal_runtime_id.clone();
        let entries = std::mem::take(&mut self.attr_plan_entries);
        let plans_ident = private_ident!("_et_plans");
        preamble.push(ModuleItem::Stmt(quote!(
          "const $plans_ident = $internal_runtime_id.__etAttrPlanBundle($bundle_ident);" as Stmt,
          plans_ident = plans_ident.clone(),
          internal_runtime_id: Expr = internal_runtime_id,
          bundle_ident: Expr = Expr::Ident(bundle_ident),
        )));
        for (template_uid, encoded) in entries {
          preamble.push(ModuleItem::Stmt(Stmt::Expr(ExprStmt {
            span: DUMMY_SP,
            expr: Box::new(Expr::Assign(AssignExpr {
              span: DUMMY_SP,
              op: AssignOp::Assign,
              left: AssignTarget::Simple(SimpleAssignTarget::Member(MemberExpr {
                span: DUMMY_SP,
                obj: Box::new(Expr::Ident(plans_ident.clone())),
                prop: MemberProp::Ident(IdentName::new(template_uid.into(), DUMMY_SP)),
              })),
              right: Box::new(Expr::Lit(Lit::Str(encoded.into()))),
            })),
          })));
        }
      }
      let insert_pos = n
        .body
        .iter()
        .position(|item| !matches!(item, ModuleItem::ModuleDecl(ModuleDecl::Import(_))))
        .unwrap_or(n.body.len());
      n.body.splice(insert_pos..insert_pos, preamble);
    }
    self.ensure_builtin_element_templates();
    if let Some(Expr::Ident(runtime_id)) = Lazy::get(&self.runtime_id) {
      prepend_stmt(
        &mut n.body,
        ModuleItem::ModuleDecl(ModuleDecl::Import(ImportDecl {
          span: DUMMY_SP,
          specifiers: vec![ImportSpecifier::Namespace(ImportStarAsSpecifier {
            span: DUMMY_SP,
            local: runtime_id.clone(),
          })],
          src: Box::new(Str {
            span: DUMMY_SP,
            raw: None,
            value: self.cfg.runtime_pkg.clone().into(),
          }),
          type_only: Default::default(),
          // asserts: Default::default(),
          with: Default::default(),
          phase: ImportPhase::Evaluation,
        })),
      );
    }
    if let Some(Expr::Ident(internal_runtime_id)) = Lazy::get(&self.internal_runtime_id) {
      prepend_stmt(
        &mut n.body,
        ModuleItem::ModuleDecl(ModuleDecl::Import(ImportDecl {
          span: DUMMY_SP,
          specifiers: vec![ImportSpecifier::Namespace(ImportStarAsSpecifier {
            span: DUMMY_SP,
            local: internal_runtime_id.clone(),
          })],
          src: Box::new(Str {
            span: DUMMY_SP,
            raw: None,
            value: internal_runtime_pkg(&self.cfg.runtime_pkg).into(),
          }),
          type_only: Default::default(),
          with: Default::default(),
          phase: ImportPhase::Evaluation,
        })),
      );
    }
  }
}
