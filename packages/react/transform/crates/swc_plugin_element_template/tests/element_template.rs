use swc_core::ecma::parser::{EsSyntax, Syntax};
use swc_plugin_element_template::{ElementTemplateAsset, JSXTransformer, JSXTransformerConfig};
use swc_plugins_shared::target::TransformTarget;
use swc_plugins_shared::transform_mode::TransformMode;

const BUILTIN_RAW_TEXT_TEMPLATE_ID: &str = "_et_builtin_raw_text";
const CONTENT_ADDRESSED_TEMPLATE_ID_LEN: usize = "_et_".len() + 12;

fn user_templates(templates: &[ElementTemplateAsset]) -> Vec<&ElementTemplateAsset> {
  templates
    .iter()
    .filter(|template| template.template_id != BUILTIN_RAW_TEXT_TEMPLATE_ID)
    .collect()
}

fn assert_content_addressed_template_id(template_id: &str) {
  let hash = template_id
    .strip_prefix("_et_")
    .unwrap_or_else(|| panic!("expected ET template id prefix, got {template_id}"));
  assert_eq!(
    template_id.len(),
    CONTENT_ADDRESSED_TEMPLATE_ID_LEN,
    "expected _et_<12hex> template id, got {template_id}"
  );
  assert!(
    hash
      .chars()
      .all(|ch| ch.is_ascii_hexdigit() && !ch.is_ascii_uppercase()),
    "expected lowercase hex content-addressed template id, got {template_id}"
  );
}

fn assert_has_single_builtin_raw_text_template(templates: &[ElementTemplateAsset]) {
  let builtin_count = templates
    .iter()
    .filter(|template| template.template_id == BUILTIN_RAW_TEXT_TEMPLATE_ID)
    .count();
  assert_eq!(
    builtin_count, 1,
    "Expected exactly one builtin raw-text template, got {}",
    builtin_count
  );
}

fn assert_single_framework_css_id_attr(
  template: &serde_json::Value,
  expected_css_id: f64,
  message: &str,
) {
  let attrs = template["attributesArray"]
    .as_array()
    .expect("attributesArray");
  let css_id_attrs = attrs
    .iter()
    .filter(|attr| attr["key"] == "css-id")
    .collect::<Vec<_>>();
  assert_eq!(css_id_attrs.len(), 1, "{message}");
  assert_eq!(css_id_attrs[0]["kind"], "static");
  assert_eq!(css_id_attrs[0]["value"].as_f64(), Some(expected_css_id));
}

fn assert_css_id_override_diagnostic(diagnostics: &[String], message: &str) {
  assert!(
    diagnostics
      .iter()
      .any(|diagnostic| { diagnostic.contains("css-id") && diagnostic.contains("overridden") }),
    "{message}, got: {diagnostics:?}"
  );
}

fn first_user_template_json_from_templates(
  templates: &[ElementTemplateAsset],
) -> serde_json::Value {
  let template = templates
    .iter()
    .find(|template| template.template_id != BUILTIN_RAW_TEXT_TEMPLATE_ID)
    .expect("should collect a user template");
  serde_json::to_value(&template.compiled_template).expect("compiled template json")
}

fn template_snapshot_json(templates: &[ElementTemplateAsset]) -> Vec<serde_json::Value> {
  templates
    .iter()
    .map(|t| {
      serde_json::json!({
          "template_id": t.template_id,
          "template": t.compiled_template
      })
    })
    .collect()
}

fn max_attr_slot_index(value: &serde_json::Value) -> Option<usize> {
  match value {
    serde_json::Value::Object(map) => {
      let own_slot = map
        .get("attrSlotIndex")
        .and_then(|slot| slot.as_u64())
        .map(|slot| slot as usize);
      map
        .values()
        .filter_map(max_attr_slot_index)
        .chain(own_slot)
        .max()
    }
    serde_json::Value::Array(values) => values.iter().filter_map(max_attr_slot_index).max(),
    _ => None,
  }
}

fn first_attribute_slots_len(code: &str) -> Option<usize> {
  use std::sync::Arc;
  use swc_core::common::{FileName, SourceMap};
  use swc_core::ecma::{
    ast::*,
    parser::{lexer::Lexer, Parser, StringInput},
    visit::{Visit, VisitWith},
  };

  #[derive(Default)]
  struct SlotInput(Option<usize>);
  impl Visit for SlotInput {
    fn visit_jsx_attr(&mut self, attr: &JSXAttr) {
      if let JSXAttrName::Ident(name) = &attr.name {
        if name.sym == "attributeSlots" && self.0.is_none() {
          if let Some(JSXAttrValue::JSXExprContainer(JSXExprContainer {
            expr: JSXExpr::Expr(expr),
            ..
          })) = &attr.value
          {
            if let Expr::Array(array) = &**expr {
              self.0 = Some(array.elems.len());
            }
          }
        }
      }
      attr.visit_children_with(self);
    }
    fn visit_call_expr(&mut self, call: &CallExpr) {
      if let Callee::Expr(callee) = &call.callee {
        if let Expr::Member(member) = &**callee {
          if let MemberProp::Ident(name) = &member.prop {
            let slot_arg_index = match name.sym.as_ref() {
              "__etHost" => Some(3),
              "__etPlainHost" => Some(2),
              _ => None,
            };
            if let Some(arg_index) = slot_arg_index {
              if self.0.is_none() {
                if let Some(arg) = call.args.get(arg_index) {
                  if let Expr::Array(array) = &*arg.expr {
                    self.0 = Some(array.elems.len());
                  }
                }
              }
            }
          }
        }
      }
      call.visit_children_with(self);
    }
  }
  let cm = Arc::<SourceMap>::default();
  let file = cm.new_source_file(FileName::Anon.into(), code.to_string());
  let lexer = Lexer::new(
    Syntax::Es(EsSyntax {
      jsx: true,
      ..Default::default()
    }),
    Default::default(),
    StringInput::from(&*file),
    None,
  );
  let module = Parser::new_from(lexer)
    .parse_module()
    .expect("valid generated code");
  let mut slots = SlotInput::default();
  module.visit_with(&mut slots);
  slots.0
}

fn assert_attribute_slots_match_template(code: &str, templates: &[ElementTemplateAsset]) {
  let expected = templates
    .iter()
    .filter(|template| template.template_id != BUILTIN_RAW_TEXT_TEMPLATE_ID)
    .filter_map(|template| max_attr_slot_index(&template.compiled_template))
    .max()
    .map(|slot| slot + 1);

  let Some(expected) = expected else {
    return;
  };

  let actual = first_attribute_slots_len(code).expect("ET output should include attributeSlots");
  assert_eq!(
    actual, expected,
    "Template Definition attrSlotIndex expects {expected} attribute slot values, but transformed JSX emitted {actual}.\n{code}"
  );
}

macro_rules! et_snapshot_test {
  ($name:ident, $input:expr) => {
    #[test]
    fn $name() {
      verify_code_and_template_json($input, stringify!($name));
    }
  };
  ($name:ident, $cfg:expr, $input:expr) => {
    #[test]
    fn $name() {
      verify_code_and_template_json_with_config($input, stringify!($name), $cfg);
    }
  };
}

et_snapshot_test!(
  should_output_template_with_static_attributes,
  r#"
    <view class="container" id="main" style="color: red;">
        <text>Hello</text>
    </view>
    "#
);

et_snapshot_test!(
  should_handle_dataset_attributes,
  r#"
    <view data-id="123" data-name="test" data-long-name="long-value">
        <text>Dataset Test</text>
    </view>
    "#
);

et_snapshot_test!(
  should_handle_nested_structure_and_dynamic_content,
  r#"
    <view class="wrapper">
        <view class="header">
            <text>Header</text>
        </view>
        <view class="content">
            {/* Expression should become an childSlot */}
            {items.map(item => <text>{item}</text>)}
        </view>
        <view class="footer">
            <text>Footer</text>
            {/* Another slot */}
            {showCopyright && <text>Copyright</text>}
        </view>
    </view>
    "#
);

et_snapshot_test!(
  should_handle_mixed_content,
  r#"
    <view>
        <text>Start</text>
        {dynamicPart}
        <view>Middle</view>
        <text>End</text>
    </view>
    "#
);

et_snapshot_test!(
  should_handle_boolean_and_number_attributes,
  r#"
    <view disabled={true} opacity={0.5} lines={2}>
        <text>Attribute Types Test</text>
    </view>
    "#
);

et_snapshot_test!(
  should_generate_attribute_slots_for_dynamic_attributes,
  r#"
    <view class="static" id={dynamicId}>
        <text data-value={value}>Dynamic Value</text>
        <view>Static</view>
    </view>
    "#
);

et_snapshot_test!(
  should_handle_complex_text_structure,
  r#"
    <view>
        <text>
            Hello
            <text>World</text>
            !
        </text>
        <text>
             First
             <text>Second</text>
             Third
        </text>
    </view>
    "#
);

et_snapshot_test!(
  should_handle_spread_attributes,
  r#"
    <view {...props} data-extra="value">
        <text>Spread Test</text>
    </view>
    "#
);

et_snapshot_test!(
  should_handle_events_lepus,
  element_template_config_for_target(TransformTarget::LEPUS),
  r#"
    <view bindtap={handleTap} catchtouchstart={handleTouch}>
        <text>Event Test</text>
    </view>
    "#
);

et_snapshot_test!(
  should_handle_events_js,
  element_template_config_for_target(TransformTarget::JS),
  r#"
    <view bindtap={handleTap} catchtouchstart={handleTouch}>
        <text>Event Test</text>
    </view>
    "#
);

et_snapshot_test!(
  should_handle_inline_styles,
  r#"
    <view style="color: red; width: 100px;">
        <text style={{ fontSize: '16px', fontWeight: 'bold' }}>Static Style</text>
        <view style={{ color: dynamicColor }}>Dynamic Style</view>
    </view>
    "#
);

et_snapshot_test!(
  should_handle_refs_lepus,
  element_template_config_for_target(TransformTarget::LEPUS),
  r#"
    <view ref={viewRef}>
        <text>Ref Test</text>
    </view>
    "#
);

et_snapshot_test!(
  should_handle_refs_js,
  element_template_config_for_target(TransformTarget::JS),
  r#"
    <view ref={viewRef}>
        <text>Ref Test</text>
    </view>
    "#
);

et_snapshot_test!(
  should_handle_dynamic_class_attributes,
  r#"
    <view class={dynamicClass} className="static-class">
        <text>Dynamic Class Test</text>
    </view>
    "#
);

et_snapshot_test!(
  should_handle_id_attributes,
  r#"
    <view id="static-id">
        <text id={dynamicId}>ID Test</text>
    </view>
    "#
);

et_snapshot_test!(
  should_isolate_arrays_with_child_slot_placeholder,
  r#"
    <view>
        {["a", "b"]}
        <text>Static</text>
        {["c", "d"]}
    </view>
    "#
);

et_snapshot_test!(
  should_handle_user_component,
  r#"
    <view>
      <Component id={1}>
        <text>hello</text>
      </Component>
    </view>
    "#
);

et_snapshot_test!(
  should_handle_interpolated_text_with_siblings_lepus,
  element_template_config_for_target(TransformTarget::LEPUS),
  r#"
    <view>
      <view id='1'>
        {items}
      </view>
       <view id='2'>
          {items.map((item) => <text>{item}</text>)}
       </view>
    </view>
    "#
);

et_snapshot_test!(
  should_handle_interpolated_text_with_siblings_js,
  element_template_config_for_target(TransformTarget::JS),
  r#"
    <view>
      <view id='1'>
        {items}
      </view>
       <view id='2'>
          {items.map((item) => <text>{item}</text>)}
       </view>
    </view>
    "#
);

et_snapshot_test!(
  should_handle_sibling_user_components,
  r#"
    <view>
      <Component>
        <text>Slot Content 1</text>
      </Component>
      <Component>
        <text>Slot Content 2</text>
      </Component>
    </view>
    "#
);

et_snapshot_test!(
  should_handle_deeply_nested_user_components,
  r#"
    <view>
      <Outer title={title}>
        <Middle enabled={enabled}>
          <Inner count={count}>
            <text>Deep Slot</text>
          </Inner>
        </Middle>
      </Outer>
    </view>
    "#
);

et_snapshot_test!(
  should_handle_background_conditional_attributes,
  r#"
      function App() {
        const attrs = __BACKGROUND__
          ? {
            0: { id: 'b' },
            2: { data: 'extra' },
          }
          : {
            0: { id: 'a' },
            1: { title: 'main' },
          };
        return (
          <view data-a={attrs} b={attrs} />
        );
      }
    "#
);

et_snapshot_test!(
  should_verify_template_structure_complex,
  r#"
    <view class="container" id={dynamicId}>
        <text>Static</text>
        <image src={url} />
    </view>
    "#
);

et_snapshot_test!(
  should_verify_text_attribute_and_child_text_slots,
  r#"
    <view>
        <text text="Explicit Text Attribute" />
        <text text={dynamicText} />
        <text>{dynamicText2}</text>
    </view>
    "#
);

et_snapshot_test!(
  should_keep_code_and_template_attribute_slots_in_sync_for_spread,
  r#"
      <view id={dynamicId} {...props} bindtap={handleTap} ref={viewRef}>
        <text>Spread Sync</text>
      </view>
    "#
);

#[track_caller]
fn transform_to_code_and_templates(
  input: &str,
  cfg: JSXTransformerConfig,
) -> (String, Vec<ElementTemplateAsset>) {
  let (code, templates, _) = transform_to_code_templates_and_diagnostics(input, cfg);
  (code, templates)
}

#[track_caller]
fn transform_to_code_templates_and_diagnostics(
  input: &str,
  cfg: JSXTransformerConfig,
) -> (String, Vec<ElementTemplateAsset>, Vec<String>) {
  transform_to_code_templates_and_diagnostics_with_mode(input, cfg, TransformMode::Test)
}

#[track_caller]
fn transform_to_code_templates_and_diagnostics_with_mode(
  input: &str,
  cfg: JSXTransformerConfig,
  mode: TransformMode,
) -> (String, Vec<ElementTemplateAsset>, Vec<String>) {
  use std::cell::RefCell;
  use std::rc::Rc;
  use std::sync::{Arc, Mutex};
  use swc_core::common::{
    comments::SingleThreadedComments,
    errors::{DiagnosticBuilder, Emitter as DiagnosticEmitter, Handler, HANDLER},
    FileName, Globals, SourceMap, GLOBALS,
  };
  use swc_core::ecma::codegen::{text_writer::JsWriter, Emitter};
  use swc_core::ecma::parser::{lexer::Lexer, Parser, StringInput};
  use swc_core::ecma::visit::VisitMutWith;

  struct DiagnosticCollector {
    messages: Arc<Mutex<Vec<String>>>,
  }

  impl DiagnosticEmitter for DiagnosticCollector {
    fn emit(&mut self, db: &mut DiagnosticBuilder<'_>) {
      self.messages.lock().unwrap().push(db.message().to_string());
    }
  }

  GLOBALS.set(&Globals::new(), || {
    let cm: Arc<SourceMap> = Arc::new(SourceMap::default());
    let fm = cm.new_source_file(FileName::Anon.into(), input.to_string());
    let diagnostics = Arc::new(Mutex::new(vec![]));
    let handler = Handler::with_emitter(
      true,
      false,
      Box::new(DiagnosticCollector {
        messages: diagnostics.clone(),
      }),
    );

    let comments = SingleThreadedComments::default();
    let lexer = Lexer::new(
      Syntax::Es(EsSyntax {
        jsx: true,
        ..Default::default()
      }),
      Default::default(),
      StringInput::from(&*fm),
      Some(&comments),
    );

    let mut parser = Parser::new_from(lexer);
    let module_result = parser.parse_module();
    let mut module = module_result.expect("Failed to parse module");

    let element_templates = Rc::new(RefCell::new(vec![]));

    let mut transformer = JSXTransformer::new_with_element_templates(
      cfg,
      Some(comments),
      mode,
      None,
      Some(element_templates.clone()),
    );

    HANDLER.set(&handler, || {
      module.visit_mut_with(&mut transformer);
    });

    let mut buf = vec![];
    {
      let mut emitter = Emitter {
        cfg: swc_core::ecma::codegen::Config::default(),
        cm: cm.clone(),
        comments: None,
        wr: JsWriter::new(cm.clone(), "\n", &mut buf, None),
      };
      emitter.emit_module(&module).expect("Failed to emit module");
    }

    let code = String::from_utf8(buf).expect("Codegen output is not valid utf8");
    let templates: Vec<_> = element_templates.borrow_mut().drain(..).collect();
    let diagnostics = diagnostics.lock().unwrap().clone();

    (code, templates, diagnostics)
  })
}

#[track_caller]
fn verify_code_and_template_json(
  input: &str,
  snapshot_name: &str,
) -> (String, Vec<ElementTemplateAsset>) {
  verify_code_and_template_json_with_config(input, snapshot_name, element_template_config())
}

fn element_template_config() -> JSXTransformerConfig {
  JSXTransformerConfig {
    preserve_jsx: true,
    ..Default::default()
  }
}

fn element_template_config_for_target(target: TransformTarget) -> JSXTransformerConfig {
  JSXTransformerConfig {
    target,
    ..element_template_config()
  }
}

fn dynamic_component_element_template_config() -> JSXTransformerConfig {
  JSXTransformerConfig {
    is_dynamic_component: Some(true),
    ..element_template_config()
  }
}

#[track_caller]
fn verify_code_and_template_json_with_config(
  input: &str,
  snapshot_name: &str,
  cfg: JSXTransformerConfig,
) -> (String, Vec<ElementTemplateAsset>) {
  let (code, templates) = transform_to_code_and_templates(input, cfg);

  assert!(!templates.is_empty(), "Should collect element templates");
  assert_attribute_slots_match_template(&code, &templates);

  insta::with_settings!({
      snapshot_path => "__combined_snapshots__",
      prepend_module_to_snapshot => false,
  }, {
      insta::assert_json_snapshot!(snapshot_name, serde_json::json!({
        "code": code,
        "templates": template_snapshot_json(&templates),
      }));
  });

  (code, templates)
}

#[test]
fn should_output_element_template_simple_lepus() {
  let (code, templates) = verify_code_and_template_json_with_config(
    r#"
      <view class="container">
        <text>Hello</text>
      </view>
    "#,
    "should_output_element_template_simple_lepus",
    element_template_config_for_target(TransformTarget::LEPUS),
  );

  assert_has_single_builtin_raw_text_template(&templates);
  assert!(!code.contains("__elementTemplateMap"));
  assert!(!code.contains("__template_"));
  assert!(code.contains("const _et_"));
  assert!(!code.contains("const __snapshot_"));

  for template in templates {
    assert!(template.template_id.starts_with("_et_"));
    if template.template_id != BUILTIN_RAW_TEXT_TEMPLATE_ID {
      assert!(code.contains(&format!("\"{}\"", template.template_id)));
    }
  }
}

#[test]
fn should_not_use_snapshot_ref_transform_in_element_template_mode() {
  let (code, _, _) = transform_to_code_templates_and_diagnostics_with_mode(
    r#"<view ref={viewRef} />"#,
    JSXTransformerConfig {
      runtime_pkg: "@custom/react".into(),
      target: TransformTarget::JS,
      ..element_template_config()
    },
    TransformMode::Development,
  );

  assert!(code.contains(r#"import * as ReactLynxInternal from "@custom/react/internal""#));
  assert!(code.contains("const _et_plans = ReactLynxInternal.__etAttrPlanBundle(_et_bundle);"));
  assert!(code.contains("_et_plans._et_"));
  assert!(code.contains("= \"r0\";"));
  assert!(code.contains("viewRef"));
  assert!(!code.contains("transformRef"));
  assert!(!code.contains("@lynx-js/react/internal"));
}

#[test]
fn should_collect_element_templates_for_dynamic_component_in_element_template_mode() {
  let (code, templates) = transform_to_code_and_templates(
    r#"
      <view class="container">
        <text>Hello</text>
      </view>
    "#,
    dynamic_component_element_template_config(),
  );

  assert!(!templates.is_empty(), "Should collect element templates");
  assert_has_single_builtin_raw_text_template(&templates);
  assert!(!code.contains("__elementTemplateMap"));
  assert!(code.contains("globDynamicComponentEntry"));
  assert!(!code.contains("templateKey"));
  assert!(!code.contains("bundleUrl"));

  let user_templates = user_templates(&templates);
  assert_eq!(user_templates.len(), 1);
  assert_content_addressed_template_id(&user_templates[0].template_id);
}

#[test]
fn should_reuse_same_content_template_id_and_asset_in_one_module() {
  let (code, templates) = transform_to_code_and_templates(
    r#"
      const first = (
        <view class="card">
          <text>Hello</text>
        </view>
      );
      const second = (
        <view class="card">
          <text>Hello</text>
        </view>
      );
    "#,
    element_template_config(),
  );

  let user_templates = user_templates(&templates);
  assert_eq!(
    user_templates.len(),
    1,
    "same compiled Template Definition should emit one user asset: {templates:#?}"
  );
  let template_id = &user_templates[0].template_id;
  assert_content_addressed_template_id(template_id);
  assert_eq!(
    code.matches("const _et_bundle =").count(),
    1,
    "module should emit one shared bundle const:\n{code}"
  );
  assert!(
    !code.contains(&format!("const {template_id} =")),
    "LEPUS target should not emit per-template id const:\n{code}"
  );
  assert_eq!(
    code
      .matches(&format!("__etPlainHost(\"{template_id}\","))
      .count(),
    2,
    "both host calls should reference the reused template id exactly once each:\n{code}"
  );
}

#[test]
fn should_keep_different_compiled_templates_on_distinct_ids() {
  let (_, templates) = transform_to_code_and_templates(
    r#"
      const first = <view class="primary" />;
      const second = <view class="secondary" />;
    "#,
    element_template_config(),
  );

  let user_templates = user_templates(&templates);
  assert_eq!(user_templates.len(), 2, "{templates:#?}");
  assert_ne!(
    user_templates[0].template_id, user_templates[1].template_id,
    "different compiled Template Definitions must not share one id"
  );
  for template in user_templates {
    assert_content_addressed_template_id(&template.template_id);
  }
}

#[test]
fn should_emit_one_attr_plan_for_interned_event_ref_and_spread_template() {
  let (code, templates) = transform_to_code_and_templates(
    r#"
      const first = <view bindtap={onTap} ref={firstRef} {...firstProps} />;
      const second = <view bindtap={onPress} ref={secondRef} {...secondProps} />;
    "#,
    element_template_config_for_target(TransformTarget::JS),
  );

  let user_templates = user_templates(&templates);
  assert_eq!(
    user_templates.len(),
    1,
    "same event/ref/spread Template Definition should intern to one asset: {templates:#?}"
  );
  let template_id = &user_templates[0].template_id;
  assert_content_addressed_template_id(template_id);
  assert_eq!(
    code.matches("__etAttrPlanBundle(").count(),
    1,
    "module should fetch the bundle attr-plan table once:\n{code}"
  );
  assert_eq!(
    code
      .matches(&format!("_et_plans.{template_id} = \"e0,r1,s2\";"))
      .count(),
    1,
    "interned template should register one encoded attr plan entry:\n{code}"
  );
  assert_attribute_slots_match_template(&code, &templates);
}

#[test]
fn should_lower_page_element_to_internal_page_helper() {
  let (code, templates, diagnostics) = transform_to_code_templates_and_diagnostics(
    r#"
      <page key={pageKey} id="root-page" bindtap={onTap} ref={pageRef}>
        <view>Page Element Test</view>
      </page>
    "#,
    element_template_config(),
  );

  assert!(
    !diagnostics
      .iter()
      .any(|message| message == "<page /> is not supported"),
    "valid <page /> should not emit unsupported diagnostic, got: {diagnostics:?}"
  );
  assert!(
    code.contains("__ElementTemplatePage"),
    "authored <page /> should lower to ET internal page helper:\n{code}"
  );
  assert!(
    code.contains("key={pageKey}") && code.contains("attributes={{"),
    "authored <page /> should use explicit key plus typed attributes:\n{code}"
  );
  assert!(
    code.contains("\"bindtap\": onTap")
      && code.contains("\"ref\": pageRef")
      && !code.contains("__ELEMENT_TEMPLATE_DIRECT_REF_MARKER"),
    "page event/ref values should remain in typed attributes:\n{code}"
  );

  let user_templates = user_templates(&templates);
  assert_eq!(
    user_templates.len(),
    1,
    "only the child view should produce a compiled ET template: {templates:?}"
  );
  let template =
    serde_json::to_value(&user_templates[0].compiled_template).expect("compiled template json");
  assert_eq!(template["type"], "view");
  assert!(
    user_templates
      .iter()
      .all(|template| template.compiled_template["type"].as_str() != Some("page")),
    "authored <page /> must not emit a page compiled template: {templates:?}"
  );
}

#[test]
fn should_lower_page_element_in_development_mode() {
  let (code, templates, diagnostics) = transform_to_code_templates_and_diagnostics_with_mode(
    r#"
      <page id="root-page">
        <view>Page Element Test</view>
      </page>
    "#,
    JSXTransformerConfig {
      runtime_pkg: "@custom/react".into(),
      ..element_template_config()
    },
    TransformMode::Development,
  );

  assert!(
    diagnostics.is_empty(),
    "valid <page /> should not emit diagnostics in development mode, got: {diagnostics:?}"
  );
  assert!(
    code.contains(r#"import * as ReactLynxInternal from "@custom/react/internal""#),
    "development mode should use the current internal runtime namespace import:\n{code}"
  );
  assert!(
    !code.contains("require("),
    "development mode should not restore the obsolete runtime require alias:\n{code}"
  );
  assert!(
    code.contains("__ElementTemplatePage"),
    "authored <page /> should lower to ET internal page helper:\n{code}"
  );
  assert_eq!(user_templates(&templates).len(), 1);
}

#[test]
fn should_follow_typed_list_carrier_for_explicit_page_children() {
  let (code, templates, diagnostics) = transform_to_code_templates_and_diagnostics(
    r#"<page id="root-page" children={explicitChild} />"#,
    element_template_config(),
  );

  assert!(
    diagnostics.is_empty(),
    "unexpected diagnostics: {diagnostics:?}"
  );
  assert!(
    code.contains("attributes={{")
      && code.contains("\"id\": \"root-page\"")
      && code.contains("\"children\": explicitChild")
      && code.contains("$0={[]}"),
    "page should inherit the current typed-list carrier contract:\n{code}"
  );
  assert!(
    user_templates(&templates).is_empty(),
    "a childless authored page should not emit a user page template: {templates:?}"
  );
}

#[test]
fn should_follow_typed_list_key_partition_order() {
  let (code, _, diagnostics) = transform_to_code_templates_and_diagnostics(
    r#"<page id={before()} key={pageKey()} ref={pageRef()} title={after()} />"#,
    element_template_config_for_target(TransformTarget::JS),
  );

  assert!(
    diagnostics.is_empty(),
    "unexpected diagnostics: {diagnostics:?}"
  );
  let before_position = code.find("before()").expect("before attr");
  let key_position = code.find("pageKey()").expect("page key");
  let ref_position = code.find("pageRef()").expect("page ref");
  let after_position = code.find("after()").expect("after attr");
  assert!(
    key_position < before_position
      && before_position < ref_position
      && ref_position < after_position,
    "page should inherit the current typed-list key partition order:\n{code}"
  );
}

#[test]
fn should_lower_spread_page_with_typed_list_carrier() {
  let (code, templates, diagnostics) = transform_to_code_templates_and_diagnostics(
    r#"
      <page key={beforeKey} id="before" {...first()} children={explicitChild} {...second()} bindtap={onTap} ref={pageRef}>
        {jsxChild}
      </page>
    "#,
    element_template_config(),
  );

  assert!(
    diagnostics.is_empty(),
    "unexpected diagnostics: {diagnostics:?}"
  );
  assert_eq!(
    code.matches("first()").count(),
    1,
    "each page spread expression must be evaluated once:\n{code}"
  );
  assert_eq!(
    code.matches("second()").count(),
    1,
    "each page spread expression must be evaluated once:\n{code}"
  );
  assert!(
    code.contains("key={beforeKey}")
      && code.contains("attributes={{")
      && code.contains("\"children\": explicitChild")
      && code.contains("...first()")
      && code.contains("...second()")
      && !code.contains("__ElementTemplatePageSpread")
      && !code.contains("__ELEMENT_TEMPLATE_DIRECT_REF_MARKER"),
    "page should collect non-key opening attrs with the typed-list carrier:\n{code}"
  );
  assert!(
    code.contains("\"bindtap\": onTap") && code.contains("\"ref\": pageRef"),
    "page event/ref values should remain in typed attributes:\n{code}"
  );
  assert!(
    code.contains("$0={jsxChild}"),
    "JSX children should use the typed logical carrier:\n{code}"
  );
  assert!(
    user_templates(&templates)
      .iter()
      .all(|template| template.compiled_template["type"].as_str() != Some("page")),
    "spread-authored <page /> must not emit a page compiled template: {templates:?}"
  );
}

#[test]
fn should_still_report_component_element_as_unsupported() {
  let (_, templates, diagnostics) = transform_to_code_templates_and_diagnostics(
    r#"
      <component is="dynamic-view">
        <view>Component Element Test</view>
      </component>
    "#,
    element_template_config(),
  );

  assert!(
    diagnostics
      .iter()
      .any(|message| message == "<component /> is not supported"),
    "expected <component /> unsupported diagnostic, got: {diagnostics:?}"
  );
  assert!(
    templates.is_empty(),
    "unsupported <component /> should not emit poisoned templates: {templates:?}"
  );
}

#[test]
fn should_report_invalid_jsx_css_id_as_diagnostic() {
  let (_, _, diagnostics) = transform_to_code_templates_and_diagnostics(
    r#"
      /**
       * @jsxCSSId abc
       */
      <view>Invalid Css Id</view>
    "#,
    element_template_config(),
  );

  assert!(
    diagnostics
      .iter()
      .any(|message| message == "@jsxCSSId must be a finite number, got `abc`"),
    "expected invalid @jsxCSSId diagnostic, got: {diagnostics:?}"
  );
}

#[test]
fn should_report_non_finite_jsx_css_id_as_diagnostic() {
  let (_, _, diagnostics) = transform_to_code_templates_and_diagnostics(
    r#"
      /**
       * @jsxCSSId NaN
       */
      <view>Invalid Css Id</view>
    "#,
    element_template_config(),
  );

  assert!(
    diagnostics
      .iter()
      .any(|message| message == "@jsxCSSId must be a finite number, got `NaN`"),
    "expected non-finite @jsxCSSId diagnostic, got: {diagnostics:?}"
  );
}

#[test]
fn should_warn_and_override_direct_user_css_id_attr() {
  let (_, templates, diagnostics) = transform_to_code_templates_and_diagnostics(
    r#"
      /**
       * @jsxCSSId 100
       */
      <view css-id="user-css-id" />
    "#,
    element_template_config(),
  );

  assert_css_id_override_diagnostic(&diagnostics, "expected direct css-id override diagnostic");

  let template = first_user_template_json_from_templates(&templates);
  assert_single_framework_css_id_attr(
    &template,
    100.0,
    "direct user css-id should be replaced by the framework css-id",
  );
}

#[test]
fn should_warn_and_override_nested_direct_user_css_id_attr() {
  let (_, templates, diagnostics) = transform_to_code_templates_and_diagnostics(
    r#"
      /**
       * @jsxCSSId 100
       */
      <view>
        <text css-id="user-css-id" />
      </view>
    "#,
    element_template_config(),
  );

  assert_css_id_override_diagnostic(
    &diagnostics,
    "expected nested direct css-id override diagnostic",
  );

  let template = first_user_template_json_from_templates(&templates);
  assert_single_framework_css_id_attr(
    &template["children"][0],
    100.0,
    "nested direct user css-id should be replaced by the framework css-id",
  );
}

#[test]
fn should_warn_and_override_dynamic_user_css_id_attr_without_reserving_slot() {
  let (code, templates, diagnostics) = transform_to_code_templates_and_diagnostics(
    r#"
      /**
       * @jsxCSSId 100
       */
      <view css-id={userCssId} />
    "#,
    element_template_config(),
  );

  assert_css_id_override_diagnostic(&diagnostics, "expected direct css-id override diagnostic");
  assert_eq!(
    first_attribute_slots_len(&code).unwrap_or_default(),
    0,
    "overridden css-id should not reserve an ET attribute slot, got: {code}"
  );
  assert!(!code.contains("userCssId"), "{code}");

  let template = first_user_template_json_from_templates(&templates);
  assert_eq!(max_attr_slot_index(&template), None, "{template}");
  assert_single_framework_css_id_attr(
    &template,
    100.0,
    "dynamic user css-id should be replaced by the framework css-id",
  );
}

#[test]
fn should_warn_and_override_nested_dynamic_user_css_id_attr_without_reserving_slot() {
  let (code, templates, diagnostics) = transform_to_code_templates_and_diagnostics(
    r#"
      /**
       * @jsxCSSId 100
       */
      <view>
        <text css-id={userCssId} />
      </view>
    "#,
    element_template_config(),
  );

  assert_css_id_override_diagnostic(
    &diagnostics,
    "expected nested dynamic css-id override diagnostic",
  );
  assert_eq!(
    first_attribute_slots_len(&code).unwrap_or_default(),
    0,
    "overridden css-id should not reserve an ET attribute slot, got: {code}"
  );
  assert!(!code.contains("userCssId"), "{code}");

  let template = first_user_template_json_from_templates(&templates);
  assert_eq!(max_attr_slot_index(&template), None, "{template}");
  assert_single_framework_css_id_attr(
    &template["children"][0],
    100.0,
    "nested dynamic user css-id should be replaced by the framework css-id",
  );
}

#[test]
fn should_lower_lepus_hosts_in_component_children_and_jsx_valued_props() {
  let (code, templates) = transform_to_code_and_templates(
    r#"const result = <Wrapper first=<view id={first()} /> second={<view id={second()} />}><view key={key()} id={third()} /></Wrapper>;"#,
    element_template_config(),
  );
  assert_eq!(user_templates(&templates).len(), 1, "{code}");
  assert_eq!(
    code.matches(".__etPlainHost(").count() + code.matches(".__etHost(").count(),
    3,
    "{code}"
  );
  assert_eq!(code.matches(".__etPlainHost(").count(), 2, "{code}");
  assert_eq!(code.matches(".__etHost(").count(), 1, "{code}");
  assert!(!code.contains("<_et_"), "{code}");
  assert!(!code.contains("attributeSlots="), "{code}");
  assert!(
    code.contains("key(), ["),
    "key evaluation must precede attributes: {code}"
  );
}
