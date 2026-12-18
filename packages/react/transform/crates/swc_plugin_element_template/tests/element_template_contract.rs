use serde_json::Value;
use std::cell::RefCell;
use std::rc::Rc;
use std::sync::Arc;
use swc_core::common::{
  comments::SingleThreadedComments,
  errors::{DiagnosticBuilder, Emitter as DiagnosticEmitter, Handler, HANDLER},
  FileName, Globals, SourceMap, GLOBALS,
};
use swc_core::ecma::codegen::{text_writer::JsWriter, Emitter};
use swc_core::ecma::parser::{lexer::Lexer, EsSyntax, Parser, StringInput, Syntax};
use swc_core::ecma::visit::VisitMutWith;
use swc_plugin_element_template::{ElementTemplateAsset, JSXTransformer, JSXTransformerConfig};
use swc_plugins_shared::target::TransformTarget;
use swc_plugins_shared::transform_mode::TransformMode;

const BUILTIN_RAW_TEXT_TEMPLATE_ID: &str = "_et_builtin_raw_text";

fn transform_to_templates(input: &str, cfg: JSXTransformerConfig) -> Vec<ElementTemplateAsset> {
  let (templates, _) = transform_fixture(input, cfg);
  templates
}

fn transform_fixture(
  input: &str,
  cfg: JSXTransformerConfig,
) -> (Vec<ElementTemplateAsset>, String) {
  struct DiagnosticCollector;

  impl DiagnosticEmitter for DiagnosticCollector {
    fn emit(&mut self, db: &mut DiagnosticBuilder<'_>) {
      panic!("unexpected transform diagnostic: {}", db.message());
    }
  }

  GLOBALS.set(&Globals::new(), || {
    let cm: Arc<SourceMap> = Arc::new(SourceMap::default());
    let fm = cm.new_source_file(FileName::Anon.into(), input.to_string());
    let comments = SingleThreadedComments::default();
    let handler = Handler::with_emitter(true, false, Box::new(DiagnosticCollector));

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
    let mut module = parser.parse_module().expect("Failed to parse module");
    let element_templates = Rc::new(RefCell::new(vec![]));

    let mut transformer = JSXTransformer::new_with_element_templates(
      cfg,
      Some(comments),
      TransformMode::Test,
      None,
      Some(element_templates.clone()),
    );

    HANDLER.set(&handler, || {
      module.visit_mut_with(&mut transformer);
    });

    let mut sink = vec![];
    let mut emitter = Emitter {
      cfg: swc_core::ecma::codegen::Config::default(),
      cm: cm.clone(),
      comments: None,
      wr: JsWriter::new(cm.clone(), "\n", &mut sink, None),
    };
    emitter.emit_module(&module).expect("Failed to emit module");

    let templates = element_templates.borrow_mut().drain(..).collect();
    (
      templates,
      String::from_utf8(sink).expect("transform output should be valid utf8"),
    )
  })
}

fn element_template_config() -> JSXTransformerConfig {
  JSXTransformerConfig {
    preserve_jsx: true,
    ..Default::default()
  }
}

fn dynamic_component_element_template_config() -> JSXTransformerConfig {
  JSXTransformerConfig {
    is_dynamic_component: Some(true),
    ..element_template_config()
  }
}

fn first_user_template_json(input: &str) -> Value {
  first_user_template_json_with_cfg(input, element_template_config())
}

fn first_user_template_json_with_cfg(input: &str, cfg: JSXTransformerConfig) -> Value {
  let templates = transform_to_templates(input, cfg);

  templates
    .into_iter()
    .find(|template| template.template_id != BUILTIN_RAW_TEXT_TEMPLATE_ID)
    .map(|template| {
      serde_json::to_value(template.compiled_template).expect("compiled template to json")
    })
    .expect("should collect a user template")
}

fn first_user_template_json_with_code(input: &str, cfg: JSXTransformerConfig) -> (String, Value) {
  let (templates, code) = transform_fixture(input, cfg);
  let template = templates
    .into_iter()
    .find(|template| template.template_id != BUILTIN_RAW_TEXT_TEMPLATE_ID)
    .map(|template| {
      serde_json::to_value(template.compiled_template).expect("compiled template to json")
    })
    .expect("should collect a user template");

  (code, template)
}

fn without_whitespace(value: &str) -> String {
  value.chars().filter(|ch| !ch.is_whitespace()).collect()
}

fn assert_single_framework_css_id_attr(template: &Value, expected_css_id: f64, message: &str) {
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
  assert!(
    attrs.iter().all(|attr| attr["key"] != "entry-name"),
    "{message}: element should not carry entry-name attrs",
  );
}

fn assert_no_css_scope_attrs(template: &Value, message: &str) {
  let attrs = template["attributesArray"]
    .as_array()
    .expect("attributesArray");
  assert!(
    attrs
      .iter()
      .all(|attr| attr["key"] != "css-id" && attr["key"] != "entry-name"),
    "{message}",
  );
}

fn assert_attr_plan_assignment(code: &str, expected_entries: &str, message: &str) {
  let marker = "const_et_plans=ReactLynxInternal.__etAttrPlanBundle(_et_bundle);_et_plans._et_";
  let start = code
    .find(marker)
    .unwrap_or_else(|| panic!("{message}, got: {code}"));
  let rest = &code[start + marker.len()..];
  let eq = rest
    .find("=\"")
    .unwrap_or_else(|| panic!("{message}, got: {code}"));
  let hash = &rest[..eq];
  let value_start = eq + 2;
  let end = rest[value_start..]
    .find("\";")
    .unwrap_or_else(|| panic!("{message}, got: {code}"));
  let entries = &rest[value_start..value_start + end];

  assert_eq!(hash.len(), 12, "{message}, got: {code}");
  assert!(
    hash
      .chars()
      .all(|ch| ch.is_ascii_hexdigit() && !ch.is_ascii_uppercase()),
    "{message}, got: {code}"
  );
  assert_eq!(entries, expected_entries, "{message}, got: {code}");
}

#[test]
fn should_emit_direct_event_attr_plan_for_js_target() {
  let (code, _) = first_user_template_json_with_code(
    r#"
      <view bindtap={handleTap} catchtouchstart={handleTouch} />
    "#,
    JSXTransformerConfig {
      target: swc_plugins_shared::target::TransformTarget::JS,
      ..element_template_config()
    },
  );
  let code = without_whitespace(&code);

  assert_attr_plan_assignment(
    &code,
    "e0,e1",
    "direct event slots should register a sparse ET attr plan",
  );
  assert!(
    code.contains("attributeSlots={[handleTap,handleTouch]}"),
    "JS target should keep raw handlers in attributeSlots before runtime preparation, got: {code}"
  );
  assert!(
    !code.contains("__etEventSlots"),
    "event slot metadata must not be passed through Preact props, got: {code}"
  );
}

#[test]
fn should_emit_direct_event_attr_plan_for_lepus_target() {
  let (code, _) = first_user_template_json_with_code(
    r#"
      <view bindtap={handleTap} catchtouchstart={handleTouch} />
    "#,
    JSXTransformerConfig {
      target: swc_plugins_shared::target::TransformTarget::LEPUS,
      ..element_template_config()
    },
  );
  let code = without_whitespace(&code);

  assert_attr_plan_assignment(
    &code,
    "e0,e1",
    "direct event slots should register a sparse ET attr plan",
  );
  assert!(
    code.contains(",void0,[1,1])"),
    "LEPUS target should keep event markers in attributeSlots before runtime preparation, got: {code}"
  );
}

#[test]
fn should_emit_spread_attr_plan_with_ref_adapter() {
  let (code, _) = first_user_template_json_with_code(
    r#"
      <view id={dynamicId} ref={viewRef} {...props} />
    "#,
    JSXTransformerConfig {
      target: swc_plugins_shared::target::TransformTarget::JS,
      ..element_template_config()
    },
  );
  let code = without_whitespace(&code);

  assert_attr_plan_assignment(
    &code,
    "r1,s2",
    "ref and spread slots should register ET attr adapters",
  );
  assert!(
    !code.contains("adaptEventAttrSlot"),
    "ref, spread, and ordinary attrs must not enter the event adapter plan, got: {code}"
  );
}

#[test]
fn should_emit_direct_main_thread_ref_attr_plan_for_js_target() {
  let (code, _) = first_user_template_json_with_code(
    r#"
      <view main-thread:ref={mainThreadRef} />
    "#,
    JSXTransformerConfig {
      target: swc_plugins_shared::target::TransformTarget::JS,
      ..element_template_config()
    },
  );
  let code = without_whitespace(&code);

  assert_attr_plan_assignment(
    &code,
    "f0",
    "direct main-thread ref slots should register an ET MTRef attr plan",
  );
  assert!(
    code.contains("attributeSlots={[mainThreadRef]}"),
    "JS target should keep raw main-thread refs in attributeSlots before runtime preparation, got: {code}"
  );
}

#[test]
fn should_emit_direct_main_thread_ref_attr_plan_for_lepus_target() {
  let (code, _) = first_user_template_json_with_code(
    r#"
      <view main-thread:ref={mainThreadRef} />
    "#,
    JSXTransformerConfig {
      target: swc_plugins_shared::target::TransformTarget::LEPUS,
      ..element_template_config()
    },
  );
  let code = without_whitespace(&code);

  assert_attr_plan_assignment(
    &code,
    "f0",
    "direct main-thread ref slots should register an ET MTRef attr plan",
  );
  assert!(
    code.contains(",void0,[mainThreadRef])"),
    "LEPUS target should keep raw main-thread refs in attributeSlots before runtime preparation, got: {code}"
  );
}

#[test]
fn should_emit_direct_gesture_attr_plan_for_both_targets() {
  use swc_plugins_shared::target::TransformTarget;

  for target in [TransformTarget::JS, TransformTarget::LEPUS] {
    let (code, template) = first_user_template_json_with_code(
      r#"<view main-thread:gesture={composedGesture} />"#,
      JSXTransformerConfig {
        target,
        ..element_template_config()
      },
    );
    let code = without_whitespace(&code);

    assert_attr_plan_assignment(
      &code,
      "g0",
      "direct Gesture should use the same ET adapter on both targets",
    );
    let raw_value_transport = if target == TransformTarget::JS {
      "attributeSlots={[composedGesture]}"
    } else {
      ",void0,[composedGesture])"
    };
    assert!(
      code.contains(raw_value_transport),
      "Gesture composition must remain a raw runtime adapter input, got: {code}"
    );
    assert_eq!(
      template["attributesArray"][0],
      serde_json::json!({
        "kind": "slot",
        "key": "main-thread:gesture",
        "attrSlotIndex": 0.0,
      }),
      "Native must receive the full Gesture namespace key"
    );
  }
}

#[test]
fn should_keep_gesture_targets_inside_one_compiled_template() {
  use swc_plugins_shared::target::TransformTarget;

  for target in [TransformTarget::JS, TransformTarget::LEPUS] {
    let (templates, code) = transform_fixture(
      r#"
        <view id={rootId} main-thread:gesture={rootGesture}>
          <text main-thread:gesture={textGesture}>Drag</text>
          <view id={childId} main-thread:gesture={childGesture} />
        </view>
      "#,
      JSXTransformerConfig {
        target,
        ..element_template_config()
      },
    );
    let user_templates = templates
      .iter()
      .filter(|template| template.template_id != BUILTIN_RAW_TEXT_TEMPLATE_ID)
      .collect::<Vec<_>>();
    assert_eq!(
      user_templates.len(),
      1,
      "Gesture targets must not split the compiled tree or add wrappers"
    );
    let template = &user_templates[0].compiled_template;
    let code = without_whitespace(&code);
    assert_attr_plan_assignment(
      &code,
      "g1,g2,g4",
      "Gesture adapters must retain the slot identity of each target",
    );
    assert!(
      code.contains("[rootId,rootGesture,textGesture,childId,childGesture]"),
      "runtime Gesture values must follow descriptor traversal order, got: {code}"
    );
    for (node, slot_index) in [
      (template, 1.0),
      (&template["children"][0], 2.0),
      (&template["children"][1], 4.0),
    ] {
      assert!(
        node["attributesArray"]
          .as_array()
          .expect("target attributes")
          .iter()
          .any(|attr| *attr
            == serde_json::json!({
              "kind": "slot",
              "key": "main-thread:gesture",
              "attrSlotIndex": slot_index,
            })),
        "Gesture slot {slot_index} must remain on its declared node: {template:?}"
      );
    }
    assert_eq!(template["children"][0]["type"], "text");
    assert_eq!(template["children"][1]["type"], "view");
  }
}

#[test]
fn should_only_adapt_direct_gesture_in_main_thread_namespace() {
  let (code, _) = first_user_template_json_with_code(
    r#"<view gesture={ordinaryValue} other:gesture={namespacedValue} />"#,
    element_template_config(),
  );
  assert!(
    !code.contains("adaptGestureAttrSlot"),
    "ordinary and unrelated namespaced attributes must not become Gesture bindings: {code}"
  );
}

#[test]
fn should_inject_css_scope_attr_for_element_template_subtree() {
  let (code, template) = first_user_template_json_with_code(
    r#"
      /**
       * @jsxCSSId 100
       */
      <view className="task-login-card">
        <text className="task-login-card-btn">Hello</text>
        <text text="Explicit Text Attribute">Child Text</text>
      </view>
    "#,
    element_template_config(),
  );
  assert!(
    !code.contains("options={{") && !code.contains("cssId"),
    "element template lowering should not emit legacy cssId create metadata, got: {code}"
  );

  assert_single_framework_css_id_attr(
    &template,
    100.0,
    "root element should carry framework css-id attr",
  );

  let children = template["children"].as_array().expect("children array");
  assert_single_framework_css_id_attr(
    &children[0],
    100.0,
    "nested text element should carry framework css-id attr",
  );
  assert_single_framework_css_id_attr(
    &children[1],
    100.0,
    "nested text element with explicit text attr should carry framework css-id attr",
  );

  let raw_text = &children[1]["children"]
    .as_array()
    .expect("explicit text child array")[0];
  assert_eq!(raw_text["type"], "raw-text");
  assert_single_framework_css_id_attr(
    raw_text,
    100.0,
    "inline raw-text child should carry framework css-id attr",
  );
}

#[test]
fn should_inject_css_scope_attr_for_each_user_template_root() {
  let templates = transform_to_templates(
    r#"
      /**
       * @jsxCSSId 100
       */
      const first = <view />;
      const second = <image />;
    "#,
    element_template_config(),
  );

  let user_templates = templates
    .into_iter()
    .filter(|template| template.template_id != BUILTIN_RAW_TEXT_TEMPLATE_ID)
    .map(|template| {
      serde_json::to_value(template.compiled_template).expect("compiled template to json")
    })
    .collect::<Vec<_>>();
  assert_eq!(
    user_templates.len(),
    2,
    "should collect both user template roots"
  );

  for template in user_templates {
    let attrs = template["attributesArray"]
      .as_array()
      .expect("attributesArray");
    assert!(
      attrs.iter().any(|attr| {
        attr["key"] == "css-id" && attr["kind"] == "static" && attr["value"].as_f64() == Some(100.0)
      }),
      "user template root should carry framework css-id attr: {template:?}",
    );
  }
}

#[test]
fn should_not_inject_css_scope_attrs_without_jsx_css_id() {
  let template = first_user_template_json(
    r#"
      <view>
        <text>Hello</text>
      </view>
    "#,
  );

  assert_no_css_scope_attrs(
    &template,
    "root element should not carry css scope attrs without @jsxCSSId",
  );
  let child = &template["children"].as_array().expect("children array")[0];
  assert_no_css_scope_attrs(
    child,
    "nested static elements should not carry css scope attrs without @jsxCSSId",
  );
}

#[test]
fn should_append_framework_css_id_after_spread_attrs() {
  let template = first_user_template_json(
    r#"
      /**
       * @jsxCSSId 100
       */
      <view {...props}>
        <text {...childProps} />
      </view>
    "#,
  );

  let attrs = template["attributesArray"]
    .as_array()
    .expect("attributesArray");
  assert_eq!(attrs[0]["kind"], "spread");
  let last_attr = attrs.last().expect("root should have attrs");
  assert_eq!(last_attr["key"], "css-id");
  assert_eq!(last_attr["kind"], "static");
  assert_eq!(last_attr["value"].as_f64(), Some(100.0));

  let child = &template["children"].as_array().expect("children array")[0];
  let child_attrs = child["attributesArray"]
    .as_array()
    .expect("child attributesArray");
  assert_eq!(child_attrs[0]["kind"], "spread");
  let child_last_attr = child_attrs.last().expect("child should have attrs");
  assert_eq!(child_last_attr["key"], "css-id");
  assert_eq!(child_last_attr["kind"], "static");
  assert_eq!(child_last_attr["value"].as_f64(), Some(100.0));
}

#[test]
fn should_preserve_text_children_when_text_attr_is_explicit() {
  let template = first_user_template_json(
    r#"
      <view>
        <text text="Explicit Text Attribute">Child Text</text>
      </view>
    "#,
  );

  let text_node = &template["children"]
    .as_array()
    .expect("root children array")[0];
  let attrs = text_node["attributesArray"]
    .as_array()
    .expect("text attributesArray");
  let text_attrs: Vec<_> = attrs.iter().filter(|attr| attr["key"] == "text").collect();
  assert_eq!(
    text_attrs.len(),
    1,
    "explicit text attr should not be duplicated by child-text optimization"
  );
  assert_eq!(text_attrs[0]["value"], "Explicit Text Attribute");

  let children = text_node["children"]
    .as_array()
    .expect("text children array");
  assert_eq!(
    children.len(),
    1,
    "child text should stay as a child when text attr is already explicit"
  );
  assert_eq!(children[0]["type"], "raw-text");
}

#[test]
fn should_preserve_text_children_when_text_attr_may_come_from_spread() {
  let template = first_user_template_json(
    r#"
      <view>
        <text {...props}>Child Text</text>
      </view>
    "#,
  );

  let text_node = &template["children"]
    .as_array()
    .expect("root children array")[0];
  let attrs = text_node["attributesArray"]
    .as_array()
    .expect("text attributesArray");
  assert!(
    attrs.iter().any(|attr| attr["kind"] == "spread"),
    "text spread descriptor should be preserved"
  );
  assert!(
    attrs.iter().all(|attr| attr["key"] != "text"),
    "static child-text optimization must not add a text attr after a spread"
  );

  let children = text_node["children"]
    .as_array()
    .expect("text children array");
  assert_eq!(
    children.len(),
    1,
    "child text should stay as a child when spread could provide text"
  );
  assert_eq!(children[0]["type"], "raw-text");
}

#[test]
fn should_inject_css_id_without_entry_name_attr_for_dynamic_component_element_template() {
  let (code, template) = first_user_template_json_with_code(
    r#"
      /**
       * @jsxCSSId 100
       */
      <view id={dynamicId}>
        <text>Hello</text>
      </view>
    "#,
    dynamic_component_element_template_config(),
  );
  assert!(
    !code.contains("entryName") && !code.contains("options={{"),
    "dynamic component ET lowering should not emit legacy entry metadata, got: {code}"
  );

  let attrs = template["attributesArray"]
    .as_array()
    .expect("attributesArray");
  assert!(
    attrs.iter().any(|attr| {
      attr["key"] == "css-id" && attr["kind"] == "static" && attr["value"].as_f64() == Some(100.0)
    }),
    "dynamic component root should carry framework css-id attr",
  );
  assert!(
    attrs.iter().all(|attr| attr["key"] != "entry-name"),
    "dynamic component root should not encode entry metadata in attrs",
  );
}

#[test]
fn should_keep_static_attribute_values_out_of_et_attribute_slots() {
  let (code, template) = first_user_template_json_with_code(
    r#"
      <view disabled title="hello
        lynx" id={1} data-count={2} data-overflow={1e400} class={cls} />
    "#,
    element_template_config(),
  );

  let attrs = template["attributesArray"]
    .as_array()
    .expect("attributesArray");
  let attr_by_key = |key: &str| {
    attrs
      .iter()
      .find(|attr| attr["key"] == key)
      .unwrap_or_else(|| panic!("missing attribute descriptor for {key}: {attrs:?}"))
  };

  assert_eq!(attr_by_key("disabled")["kind"], "static");
  assert_eq!(attr_by_key("disabled")["value"].as_bool(), Some(true));
  assert_eq!(attr_by_key("id")["kind"], "static");
  assert_eq!(attr_by_key("id")["value"].as_f64(), Some(1.0));
  assert_eq!(attr_by_key("data-count")["kind"], "static");
  assert_eq!(attr_by_key("data-count")["value"].as_f64(), Some(2.0));
  assert_eq!(attr_by_key("data-overflow")["kind"], "slot");
  assert_eq!(
    attr_by_key("data-overflow")["attrSlotIndex"].as_f64(),
    Some(0.0)
  );
  assert_eq!(attr_by_key("class")["kind"], "slot");
  assert_eq!(attr_by_key("class")["attrSlotIndex"].as_f64(), Some(1.0));
  let code = without_whitespace(&code);
  assert!(
    code.contains("__etPlainHost(\"_et_"),
    "overflowed numeric literals should stay observable via ET attribute slots, got: {code}"
  );
  assert!(
    code.contains(",_et_bundle,[1e400,cls])"),
    "overflowed numeric literals should stay observable via ET attribute slots, got: {code}"
  );
}

#[test]
fn should_pass_timing_flags_to_native_as_plain_attributes() {
  for input in [
    r#"<text __lynx_timing_flag="__lynx_timing_actual_fmp" />"#,
    r#"<text __lynx_timing_flag={"__lynx_timing_actual_fmp"} />"#,
  ] {
    let template = first_user_template_json(input);
    assert_eq!(
      template["attributesArray"],
      serde_json::json!([{
        "kind": "static",
        "key": "__lynx_timing_flag",
        "value": "__lynx_timing_actual_fmp"
      }]),
    );
  }

  let (code, template) = first_user_template_json_with_code(
    r#"<text __lynx_timing_flag={flag} />"#,
    element_template_config(),
  );
  assert_eq!(
    template["attributesArray"],
    serde_json::json!([{
      "kind": "slot",
      "key": "__lynx_timing_flag",
      "attrSlotIndex": 0.0
    }]),
  );
  assert!(
    without_whitespace(&code).contains(",[flag])"),
    "Expected the raw timing flag in the attribute slot, got: {code}"
  );
  assert!(
    !code.contains("__etAttrPlanBundle"),
    "LEPUS timing flags must not emit attr plan entries, got: {code}"
  );

  let mut js_cfg = element_template_config();
  js_cfg.target = TransformTarget::JS;
  let (js_static_code, _) = first_user_template_json_with_code(
    r#"<text __lynx_timing_flag="__lynx_timing_actual_fmp" />"#,
    js_cfg.clone(),
  );
  assert!(
    without_whitespace(&js_static_code).contains("=\"T\";"),
    "JS target should mark static timing flag templates in attr plan, got: {js_static_code}"
  );

  let (js_null_code, _) =
    first_user_template_json_with_code(r#"<text __lynx_timing_flag={null} />"#, js_cfg.clone());
  assert!(
    !js_null_code.contains("__etAttrPlanBundle"),
    "JS target should not mark static null timing flags in attr plan, got: {js_null_code}"
  );

  let (js_dynamic_code, _) =
    first_user_template_json_with_code(r#"<text __lynx_timing_flag={flag} />"#, js_cfg);
  assert!(
    without_whitespace(&js_dynamic_code).contains("=\"t0\";"),
    "JS target should register dynamic timing flag slot adapter in attr plan, got: {js_dynamic_code}"
  );
}

#[test]
fn should_not_consume_hidden_et_slots_for_list_item_platform_attrs() {
  let (code, template) = first_user_template_json_with_code(
    r#"
      <list-item item-key={itemKey} recyclable>
        <text>Hello</text>
      </list-item>
    "#,
    element_template_config(),
  );

  let attrs = template["attributesArray"]
    .as_array()
    .expect("attributesArray");
  let item_key = attrs
    .iter()
    .find(|attr| attr["key"] == "item-key")
    .expect("item-key descriptor");
  let recyclable = attrs
    .iter()
    .find(|attr| attr["key"] == "recyclable")
    .expect("recyclable descriptor");

  assert_eq!(item_key["kind"], "slot");
  assert_eq!(item_key["attrSlotIndex"].as_f64(), Some(0.0));
  assert_eq!(recyclable["kind"], "static");
  assert_eq!(recyclable["value"].as_bool(), Some(true));
  let code = without_whitespace(&code);
  assert!(
    code.contains(",void0,_et_attrs,void0,") && code.contains(")([itemKey])"),
    "legacy list platform info must not consume ET attribute slots, got: {code}"
  );
  assert!(
    code.contains(",{\"item-key\":_et_attrs[0],\"recyclable\":true})"),
    "list item platform info should share evaluated attributeSlots bindings, got: {code}"
  );
  assert_eq!(
    code.matches("itemKey").count(),
    1,
    "itemKey should only be read once, got: {code}"
  );
}

#[test]
fn should_evaluate_dynamic_list_item_platform_attrs_and_spread_once() {
  for target in [TransformTarget::LEPUS, TransformTarget::JS] {
    let mut cfg = element_template_config();
    cfg.target = target;
    let (_, code) = transform_fixture(
      r#"
        <list>
          <list-item key={getKey()} className={getCls()} item-key={getItemKey()} {...getProps()} recyclable>
            <text>{getText()}</text>
          </list-item>
        </list>
      "#,
      cfg,
    );

    assert_eq!(
      code.matches("getKey()").count(),
      1,
      "key should be evaluated once for {target:?}, got: {code}"
    );
    assert_eq!(
      code.matches("getCls()").count(),
      1,
      "non-platform attr should be evaluated once for {target:?}, got: {code}"
    );
    assert_eq!(
      code.matches("getItemKey()").count(),
      1,
      "dynamic item-key should be evaluated once for {target:?}, got: {code}"
    );
    assert_eq!(
      code.matches("getProps()").count(),
      1,
      "spread should be evaluated once for {target:?}, got: {code}"
    );
    assert_eq!(
      code.matches("getText()").count(),
      1,
      "child should be evaluated once for {target:?}, got: {code}"
    );
    let compact = without_whitespace(&code);
    assert!(
      compact.contains("\"item-key\":_et_attrs[1]") && compact.contains("..._et_attrs[2]"),
      "platform info should read shared attributeSlots bindings for {target:?}, got: {code}"
    );
    assert!(
      compact.contains("(getKey(),[getCls(),getItemKey(),{...getProps()}],"),
      "call arguments should preserve key -> attributeSlots -> children order and snapshot spread for {target:?}, got: {code}"
    );
  }

  let mut js_cfg = element_template_config();
  js_cfg.target = TransformTarget::JS;
  let (_, multi_child_code) = transform_fixture(
    r#"
      <list>
        <list-item key={getKey()} item-key={getItemKey()} {...getProps()}>
          <text>{getFirst()}</text>
          <text>{getSecond()}</text>
        </list-item>
      </list>
    "#,
    js_cfg,
  );
  let multi_compact = without_whitespace(&multi_child_code);
  assert!(
    multi_compact.contains("(_et_key,_et_attrs,_et_child_0,_et_child_1)=>"),
    "multiple JS dynamic child slots must use distinct IIFE parameter names, got: {multi_child_code}"
  );
}

#[test]
fn should_keep_await_and_yield_outside_single_eval_list_item_arrow() {
  let mut js_cfg = element_template_config();
  js_cfg.target = TransformTarget::JS;
  let (_, async_code) = transform_fixture(
    r#"
      async function renderItem() {
        return (
          <list-item key={await getKey()} item-key={await getItemKey()}>
            <text>{await getText()}</text>
          </list-item>
        );
      }
    "#,
    js_cfg.clone(),
  );
  let arrow_start = async_code.find("=>").expect("arrow body");
  let call_args_start = async_code.rfind(")(").expect("IIFE call args");
  assert!(
    !async_code[arrow_start..call_args_start].contains("await"),
    "await must stay in enclosing call args, not inside non-async arrow: {async_code}"
  );
  assert_eq!(async_code.matches("await ").count(), 3, "{async_code}");

  let (_, gen_code) = transform_fixture(
    r#"
      function* renderItems() {
        yield (
          <list-item item-key={yield 1}>
            <text>{yield 2}</text>
          </list-item>
        );
      }
    "#,
    js_cfg.clone(),
  );
  let gen_arrow_start = gen_code.find("=>").expect("arrow body");
  let gen_call_args_start = gen_code.rfind(")(").expect("IIFE call args");
  assert!(
    !gen_code[gen_arrow_start..gen_call_args_start].contains("yield"),
    "yield must stay in enclosing call args, not inside arrow: {gen_code}"
  );

  for unbraced_key_src in [
    r#"
      async function renderWithElementKey() {
        return <list-item key=<Key value={await loadKey()} /> item-key={await getItemKey()} />;
      }
    "#,
    r#"
      async function renderWithFragmentKey() {
        return <list-item key=<>{await loadKey()}</> item-key={await getItemKey()} />;
      }
    "#,
  ] {
    let (_, key_code) = transform_fixture(unbraced_key_src, js_cfg.clone());
    let key_arrow_start = key_code.find("=>").expect("arrow body");
    let key_call_args_start = key_code.rfind(")(").expect("IIFE call args");
    assert!(
      !key_code[key_arrow_start..key_call_args_start].contains("await"),
      "unbraced JSX key must be hoisted into IIFE call args: {key_code}"
    );
    assert_eq!(key_code.matches("await ").count(), 2, "{key_code}");
  }
}

#[test]
fn should_lower_exact_list_as_typed_runtime_host() {
  let (templates, code) = transform_fixture(
    r#"
      <list id={listId} className="feed">
        <list-item key="a" item-key={firstKey} full-span />
        <list-item key="b" item-key={secondKey} recyclable />
      </list>
    "#,
    element_template_config(),
  );

  let user_templates: Vec<_> = templates
    .into_iter()
    .filter(|template| template.template_id != BUILTIN_RAW_TEXT_TEMPLATE_ID)
    .map(|template| serde_json::to_value(template.compiled_template).expect("compiled template"))
    .collect();

  assert!(
    user_templates
      .iter()
      .all(|template| template["type"] != "list"),
    "exact list must stay as a typed runtime host instead of a compiled template: {user_templates:?}"
  );
  assert!(
    user_templates
      .iter()
      .any(|template| template["type"] == "list-item"),
    "non-defer list items should remain ordinary compiled ET roots: {user_templates:?}"
  );

  let code = without_whitespace(&code);
  assert!(
    code.contains("<listattributes={{\"id\":listId,\"class\":\"feed\"}}$0={["),
    "ET list output should expose exact list, attributes, and $0 logical children, got: {code}"
  );
  assert!(
    code.contains(",{\"item-key\":_et_attrs[0],\"full-span\":true})")
      && code.contains(")([firstKey])")
      && code.contains(",{\"item-key\":_et_attrs[0],\"recyclable\":true})")
      && code.contains(")([secondKey])"),
    "list item roots should carry platform info sharing evaluated attributeSlots, got: {code}"
  );
}

#[test]
fn should_keep_slot_descriptor_order_for_dynamic_attr_spread_event_and_ref() {
  let (code, template) = first_user_template_json_with_code(
    r#"
      <view id={dynamicId} {...props} bindtap={handleTap} ref={viewRef} />
    "#,
    element_template_config(),
  );
  let code = without_whitespace(&code);
  assert_attr_plan_assignment(
    &code,
    "s1,e2,r3",
    "spread, direct event, and ref adapters should keep their descriptor slot order",
  );

  let attrs = template["attributesArray"]
    .as_array()
    .expect("attributesArray");
  assert_eq!(attrs.len(), 4);

  assert_eq!(attrs[0]["kind"], "slot");
  assert_eq!(attrs[0]["key"], "id");
  assert_eq!(attrs[0]["attrSlotIndex"].as_f64(), Some(0.0));

  assert_eq!(attrs[1]["kind"], "spread");
  assert_eq!(attrs[1]["attrSlotIndex"].as_f64(), Some(1.0));

  assert_eq!(attrs[2]["kind"], "slot");
  assert_eq!(attrs[2]["key"], "bindtap");
  assert_eq!(attrs[2]["attrSlotIndex"].as_f64(), Some(2.0));

  assert_eq!(attrs[3]["kind"], "slot");
  assert_eq!(attrs[3]["key"], "ref");
  assert_eq!(attrs[3]["attrSlotIndex"].as_f64(), Some(3.0));
}

#[test]
fn should_keep_main_thread_attr_descriptor_keys_for_namespaced_attrs() {
  let (code, template) = first_user_template_json_with_code(
    r#"
      <view main-thread:bindtap={handleTap} main-thread:ref={viewRef} />
    "#,
    element_template_config(),
  );
  let code = without_whitespace(&code);
  assert_attr_plan_assignment(
    &code,
    "m0,f1",
    "main-thread event and ref must use the ET MTEvent/MTRef adapters",
  );
  assert!(
    code.contains(",void0,[handleTap,viewRef])"),
    "default LEPUS target should keep raw main-thread refs in attributeSlots before runtime preparation, got: {code}"
  );

  let attrs = template["attributesArray"]
    .as_array()
    .expect("attributesArray");
  assert_eq!(attrs.len(), 3);

  assert_eq!(attrs[0]["kind"], "slot");
  assert_eq!(attrs[0]["key"], "main-thread:bindtap");
  assert_eq!(attrs[0]["attrSlotIndex"].as_f64(), Some(0.0));

  assert_eq!(attrs[1]["kind"], "slot");
  assert_eq!(attrs[1]["key"], "main-thread:ref");
  assert_eq!(attrs[1]["attrSlotIndex"].as_f64(), Some(1.0));

  assert_eq!(attrs[2]["kind"], "static");
  assert_eq!(attrs[2]["key"], "flatten");
  assert_eq!(attrs[2]["value"], false);
}

#[test]
fn should_not_emit_mt_event_adapter_for_non_event_main_thread_attrs() {
  let (code, template) = first_user_template_json_with_code(
    r#"
      <view main-thread:id={getId} />
    "#,
    element_template_config(),
  );
  let code = without_whitespace(&code);
  assert!(
    !code.contains("adaptMTEventAttrSlot"),
    "non-event main-thread attrs are future-track scoped and must not use the MTEvent adapter, got: {code}"
  );
  assert!(
    !code.contains("adaptEventAttrSlot"),
    "non-event main-thread attrs must not use the ordinary event adapter, got: {code}"
  );
  assert!(
    !code.contains("adaptRefAttrSlot"),
    "non-event main-thread attrs must not use the ordinary ref adapter, got: {code}"
  );

  let attrs = template["attributesArray"]
    .as_array()
    .expect("attributesArray");
  assert_eq!(attrs.len(), 1);

  assert_eq!(attrs[0]["kind"], "slot");
  assert_eq!(attrs[0]["key"], "main-thread:id");
  assert_eq!(attrs[0]["attrSlotIndex"].as_f64(), Some(0.0));
}

#[test]
fn should_treat_unknown_namespaced_attrs_as_regular_attrs() {
  let template = first_user_template_json(
    r#"
      <view custom:flag={flag} custom:static={1} />
    "#,
  );

  let attrs = template["attributesArray"]
    .as_array()
    .expect("attributesArray");
  assert_eq!(attrs.len(), 2);

  assert_eq!(attrs[0]["kind"], "slot");
  assert_eq!(attrs[0]["key"], "custom:flag");
  assert_eq!(attrs[0]["attrSlotIndex"].as_f64(), Some(0.0));

  assert_eq!(attrs[1]["kind"], "static");
  assert_eq!(attrs[1]["key"], "custom:static");
  assert_eq!(attrs[1]["value"].as_f64(), Some(1.0));
}

#[test]
fn should_skip_lynx_part_id_without_reserving_attr_slot() {
  let template = first_user_template_json(
    r#"
      <view __lynx_part_id={partId} id={dynamicId} />
    "#,
  );

  let attrs = template["attributesArray"]
    .as_array()
    .expect("attributesArray");
  assert_eq!(attrs.len(), 1);

  assert_eq!(attrs[0]["kind"], "slot");
  assert_eq!(attrs[0]["key"], "id");
  assert_eq!(attrs[0]["attrSlotIndex"].as_f64(), Some(0.0));
}

#[test]
fn should_keep_child_slot_indices_stable_for_mixed_dynamic_children() {
  let template = first_user_template_json(
    r#"
      <view>
        <text>static</text>
        {first}
        <image />
        {second}
      </view>
    "#,
  );

  let children = template["children"].as_array().expect("children array");
  assert_eq!(children[0]["kind"], "element");
  assert_eq!(children[0]["type"], "text");
  assert_eq!(children[1]["kind"], "childSlot");
  assert_eq!(children[1]["elementSlotIndex"].as_f64(), Some(0.0));
  assert_eq!(children[1]["type"], "slot");
  assert_eq!(children[2]["kind"], "element");
  assert_eq!(children[2]["type"], "image");
  assert_eq!(children[3]["kind"], "childSlot");
  assert_eq!(children[3]["elementSlotIndex"].as_f64(), Some(1.0));
  assert_eq!(children[3]["type"], "slot");
}

#[test]
fn should_extract_dynamic_key_child_as_child_slot() {
  let templates = transform_to_templates(
    r#"
      <view>
        <text key={item.id}>Child Text</text>
      </view>
    "#,
    element_template_config(),
  );
  let template = templates
    .into_iter()
    .map(|template| {
      serde_json::to_value(template.compiled_template).expect("compiled template to json")
    })
    .find(|template| template["type"] == "view")
    .expect("root view template");

  let children = template["children"].as_array().expect("children array");
  assert_eq!(children.len(), 1);
  assert_eq!(children[0]["kind"], "childSlot");
  assert_eq!(children[0]["elementSlotIndex"].as_f64(), Some(0.0));
  assert_eq!(children[0]["type"], "slot");
}

#[test]
fn should_preserve_user_wrapper_elements_as_template_nodes() {
  let template = first_user_template_json(
    r#"
      <view>
        <wrapper id="user-wrapper">
          <text>content</text>
        </wrapper>
        {dynamicChild}
      </view>
    "#,
  );

  let children = template["children"].as_array().expect("children array");
  assert_eq!(children[0]["kind"], "element");
  assert_eq!(children[0]["type"], "wrapper");

  let wrapper_attrs = children[0]["attributesArray"]
    .as_array()
    .expect("wrapper attributesArray");
  assert_eq!(wrapper_attrs[0]["key"], "id");
  assert_eq!(wrapper_attrs[0]["kind"], "static");
  assert_eq!(wrapper_attrs[0]["value"], "user-wrapper");

  assert_eq!(children[1]["kind"], "childSlot");
  assert_eq!(children[1]["elementSlotIndex"].as_f64(), Some(0.0));
}

#[test]
fn ordered_child_slots_are_lepus_only_and_preserve_template_identity() {
  use swc_plugins_shared::target::TransformTarget;

  let input = r#"<view key={key()} id={attr()}><view>{first()}</view><text>static</text><view>{second()}</view></view>"#;
  let mut expected_templates = None;
  for target in [
    TransformTarget::LEPUS,
    TransformTarget::JS,
    TransformTarget::MIXED,
  ] {
    let (templates, code) = transform_fixture(
      input,
      JSXTransformerConfig {
        target,
        ..element_template_config()
      },
    );
    let templates = templates
      .into_iter()
      .map(|template| {
        (
          template.template_id,
          serde_json::to_value(template.compiled_template).unwrap(),
        )
      })
      .collect::<Vec<_>>();
    if let Some(expected) = &expected_templates {
      assert_eq!(&templates, expected);
    } else {
      expected_templates = Some(templates);
    }
    let code = without_whitespace(&code);
    if target == TransformTarget::LEPUS {
      assert!(code.contains(",[first(),second()],void0,true)"), "{code}");
      assert!(!code.contains("$0="), "{code}");
    } else {
      assert!(code.contains("$0={first()}$1={second()}"), "{code}");
      assert!(!code.contains("slotChildren="), "{code}");
      assert!(!code.contains(".__etHost("), "{code}");
    }
    let positions = ["key()", "attr()", "first()", "second()"].map(|expr| {
      assert_eq!(code.matches(expr).count(), 1, "{code}");
      code.find(expr).unwrap()
    });
    assert!(positions.windows(2).all(|pair| pair[0] < pair[1]), "{code}");
  }
}

#[test]
fn should_specialize_only_adapter_free_lepus_hosts_without_list_item_metadata() {
  use swc_plugins_shared::target::TransformTarget;
  for (input, plain) in [
    ("<view id={id} />", true),
    ("<view><Child /></view>", true),
    ("<view bindtap={onTap} />", false),
    ("<view ref={ref} />", false),
    ("<view main-thread:ref={ref} />", false),
    ("<view main-thread:bindtap={onTap} />", false),
    ("<view {...props} />", false),
    ("<list-item item-key={key} />", false),
  ] {
    for target in [
      TransformTarget::LEPUS,
      TransformTarget::JS,
      TransformTarget::MIXED,
    ] {
      let (_, code) = transform_fixture(
        input,
        JSXTransformerConfig {
          target,
          ..element_template_config()
        },
      );
      assert_eq!(
        without_whitespace(&code).contains(".__etPlainHost("),
        plain && target == TransformTarget::LEPUS,
        "{input}: {code}"
      );
      if target == TransformTarget::LEPUS && !plain {
        assert!(code.contains(".__etHost("), "{input}: {code}");
      }
    }
  }
}
