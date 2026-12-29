// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! css-values-5 §8.3 `if()` and §10 `sibling-index()` / `sibling-count()`
//! under the `lynx` feature: the argument grammar a declaration is checked
//! against at parse time, the `<if-condition>` grammar a branch is parsed
//! with after substitution, and the evaluation of conditions that need no
//! element.
//!
//! The experimental web runtime needs both because its UA sheets select the
//! child at the initial index of a scroll-view, list, swiper or viewpager with
//! them. The file also tests, on the detached test element, which `style()`
//! tests make the property that holds an `if()` depend on the font size (the
//! cycle with `font-size`), and which properties a range in a `style()` test
//! reads by following values that are names, including the cycles that this
//! makes. Invalidation needs a document and is not tested here.

use crate::lynx_anchor_positioning::computed;
use cssparser::Parser as CssParser;
use euclid::{Scale, Size2D};
use servo_arc::Arc;
use stylo::context::QuirksMode;
use stylo::custom_properties::{ComputedSubstitutionFunctions, Name, VariableValue};
use stylo::custom_properties_map::CustomPropertiesMap;
use stylo::device::servo::FontMetricsProvider;
use stylo::device::Device;
use stylo::dom::{AttributeTracker, DummyElementContext};
use stylo::font_metrics::FontMetrics;
use stylo::media_queries::MediaType;
use stylo::parser::{Parse, ParserContext};
use stylo::properties::declaration_block::parse_one_declaration_into;
use stylo::properties::{
  style_structs, ComputedValues, PropertyDeclaration, PropertyId, SourcePropertyDeclaration,
};
use stylo::properties_and_values::rule::Descriptors as PropertyDescriptors;
use stylo::properties_and_values::value::ComputedValue as ComputedRegisteredValue;
use stylo::queries::condition::StyleQuerySubject;
use stylo::queries::if_condition::IfCondition;
use stylo::queries::values::PrefersColorScheme;
use stylo::servo::media_features::PointerCapabilities;
use stylo::stylesheets::container_rule::ContainerSizeQuery;
use stylo::stylesheets::{CssRuleType, Origin, UrlExtraData};
use stylo::stylist::Stylist;
use stylo::substitution::var::CustomPropertyName;
use stylo::substitution::{AttrTaint, SubstitutionArgument, SubstitutionFunction};
use stylo::values::computed::font::GenericFontFamily;
use stylo::values::computed::{CSSPixelLength, Context};
use stylo::values::specified::font::QueryFontMetricsFlags;
use stylo::values::specified::{Integer, Length};
use stylo_traits::{CSSPixel, DevicePixel, ParsingMode};

fn url_data() -> UrlExtraData {
  UrlExtraData::from(::url::Url::parse("https://example.com/").unwrap())
}

fn declaration(name: &str, value: &str) -> Result<PropertyDeclaration, ()> {
  let id = PropertyId::parse_enabled_for_all_content(name).map_err(|_| ())?;
  let mut declarations = SourcePropertyDeclaration::default();
  parse_one_declaration_into(
    &mut declarations,
    id,
    value,
    Origin::Author,
    &url_data(),
    None,
    ParsingMode::DEFAULT,
    QuirksMode::NoQuirks,
    CssRuleType::Style,
  )
  .map_err(|_| ())?;
  Ok(declarations.declarations.remove(0))
}

/// Whether `value` parses for `name` as a value that substitutes later.
fn substitutes_later(name: &str, value: &str) -> bool {
  matches!(
    declaration(name, value),
    Ok(PropertyDeclaration::WithVariables(..) | PropertyDeclaration::Custom(..))
  )
}

fn variable_value(css: &str) -> VariableValue {
  let url_data = url_data();
  let context = ParserContext::new(
    Origin::Author,
    &url_data,
    Some(CssRuleType::Style),
    ParsingMode::DEFAULT,
    QuirksMode::NoQuirks,
    Default::default(),
    None,
    None,
    AttrTaint::default(),
  );
  VariableValue::parse(&context, &mut CssParser::new(css)).expect("a declaration value")
}

// ---------------------------------------------------------------------------
// The argument grammar, checked when the declaration is parsed.

#[test]
fn if_is_an_arbitrary_substitution_function() {
  for value in [
    "if(style(--x): red)",
    "if(style(--x): red;)",
    "if(style(--x): red; else: blue)",
    "if(style(--x): red; else: blue;)",
    "if( style( --x : 3 ) : red )",
    "if(style(--x):)",
    "if(style(--x): ;)",
    "if(else: red; style(--x): blue; else: green)",
    "if(media(width > 1px): red)",
    "if(supports(display: flex): red)",
    // Conditions are parsed only after substitution: anything with a
    // top-level `:` is a well-formed branch.
    "if(anything at all: red)",
    "if(var(--cond): red)",
    "if(style(--x): if(style(--y): a; else: b); else: c)",
    "if(if(else: else; else: x): red)",
    "var(--missing, if(else: red))",
    // Values may hold commas, colons and `{}` blocks.
    "if(else: rgb(0, 128, 0))",
    "if(else: a, b: c)",
    "if(else: {a})",
    // Nested commas and blocks in a condition are not top-level.
    "if(unknown(a, b): red)",
    "if((a {b}): red)",
    // A condition that will not parse as an <if-condition> is still a
    // well-formed branch; it is skipped at computed-value time.
    "if(style(--x: 1) foo: red; else: blue)",
    // Unclosed at the end of the value, closed implicitly.
    "if(style(--x): red",
  ] {
    assert!(
      substitutes_later("color", value),
      "`color: {value}` must parse"
    );
    assert!(substitutes_later("--p", value), "`--p: {value}` must parse");
  }
}

#[test]
fn if_arguments_that_break_the_argument_grammar_do_not_parse() {
  for value in [
    "if()",
    "if( )",
    "if(;)",
    "if(style(--x))",
    "if(style(--x) red)",
    "if(: red)",
    "if(  : red)",
    "if(/* */: red)",
    "if(style(--x): red;;)",
    "if(style(--x): red; ;)",
    "if(style(--x): red; else)",
    "if(style(--x): red!)",
    "if(style(--x): red !important)",
    "if(!style(--x): red)",
    "if(style(--x) !: red)",
    // A condition excludes top-level commas and `{}` blocks too.
    "if(style(--x: 1), else: red)",
    "if(style(--x: 1) {x}: red; else: blue)",
    "if({else}: red; else: blue)",
    "if(a, b: c)",
  ] {
    // A custom property takes any token stream, but not a broken if().
    assert!(
      declaration("color", value).is_err(),
      "`color: {value}` must not parse"
    );
    assert!(
      declaration("--p", value).is_err(),
      "`--p: {value}` must not parse"
    );
  }
}

#[test]
fn an_if_reference_records_its_branches() {
  let value = variable_value("a if(style(--x): b; media(width > 1px): c var(--d); else:) e");
  let refs = &value.references.refs;
  assert_eq!(refs.len(), 1, "nested references belong to their branch");
  let SubstitutionFunction::If(ref reference) = refs[0].function else {
    panic!("the reference must be an if()");
  };
  assert_eq!(reference.branches.len(), 3);
  let value_references = &reference.branches[1].value.references.refs;
  assert_eq!(value_references.len(), 1);
  let SubstitutionFunction::Var(ref var) = value_references[0].function else {
    panic!("the nested reference must be a var()");
  };
  assert_eq!(
    var.name,
    SubstitutionArgument::Parsed(CustomPropertyName(Name::from("d")))
  );
  assert!(value.has_references());
}

#[test]
fn nested_references_raise_the_outer_flags() {
  use stylo::substitution::ReferenceFlags;
  let value = variable_value("if(else: attr(data-x))");
  assert!(value.references.flags.contains(ReferenceFlags::ATTR));
  // style() reads custom properties, which is what VAR stands for.
  assert!(value.references.flags.contains(ReferenceFlags::VAR));
  assert!(value.is_attr_tainted());
}

#[test]
fn if_is_case_insensitive_like_other_functions() {
  let value = variable_value("IF(else: a)");
  assert!(matches!(
    value.references.refs[0].function,
    SubstitutionFunction::If(..)
  ));
}

// ---------------------------------------------------------------------------
// The `<if-condition>` grammar, applied to substituted text.

fn condition(css: &str) -> Option<IfCondition> {
  IfCondition::parse(css, &url_data(), QuirksMode::NoQuirks)
}

#[test]
fn if_conditions_parse() {
  for css in [
    "else",
    "ELSE",
    "style(--x)",
    "style(--x: 3)",
    "style(--x: 3 !important)",
    "style(not (--x))",
    "style((--x) and (--y: 1))",
    "style((--x) or ((--y) and (--z)))",
    "style(--x > 3)",
    "style(1 < --x <= 5)",
    "style(sibling-index() = 2)",
    "media(width > 1px)",
    "media(color)",
    "media((width > 1px) and (height < 1px))",
    "supports(display: flex)",
    "supports((display: flex) or (display: grid))",
    "supports(selector(a > b))",
    "not style(--x)",
    "style(--x) and media(width > 1px) and supports(display: flex)",
    "style(--x) or (media(width > 1px) and supports(display: flex))",
    // <general-enclosed> parses, as unknown.
    "unknown(1)",
    "(unknown)",
    "style(style(--x))",
    "style(color: red)",
    "style()",
    "supports(display)",
    "media(screen)",
  ] {
    assert!(
      condition(css).is_some(),
      "`{css}` must parse as an <if-condition>"
    );
  }
}

#[test]
fn if_conditions_that_do_not_parse() {
  for css in [
    "",
    "else else",
    "else and style(--x)",
    "style(--x) and else",
    "invalid",
    "style(--x) and invalid",
    "style(--x) and style(--y) or style(--z)",
    "style(--x) and not style(--y)",
    "not not style(--x)",
    "style(--x) style(--y)",
    "3",
  ] {
    assert!(condition(css).is_none(), "`{css}` must not parse");
  }
}

#[test]
fn if_condition_reports_the_properties_it_queries() {
  let parsed =
    condition("style(--a) or (style((--b: 1) and (3 < --c)) and media(width > 1px))").unwrap();
  let mut queried = Vec::new();
  parsed.for_each_queried_property(&mut |name| queried.push(name.to_string()));
  assert_eq!(queried, ["a", "b", "c"]);
}

// ---------------------------------------------------------------------------
// Evaluation that needs no element.

#[derive(Debug)]
struct TestFontMetricsProvider;

impl FontMetricsProvider for TestFontMetricsProvider {
  fn query_font_metrics(
    &self,
    _vertical: bool,
    _font: &style_structs::Font,
    _base_size: CSSPixelLength,
    _flags: QueryFontMetricsFlags,
  ) -> FontMetrics {
    FontMetrics::default()
  }

  fn base_size_for_generic(&self, _: GenericFontFamily) -> stylo::values::computed::Length {
    stylo::values::computed::Length::new(16.0)
  }
}

fn device() -> Device {
  Device::new(
    ComputedValues::initial_values_with_font_override(style_structs::Font::initial_values()),
    Box::new(TestFontMetricsProvider),
    "Submit".into(),
    (0, 0),
    stylo::device::servo::MediaData {
      media_type: MediaType::screen(),
      viewport_size: Size2D::<f32, CSSPixel>::new(800.0, 600.0),
      device_size: Size2D::<f32, DevicePixel>::new(800.0, 600.0),
      device_pixel_ratio: Scale::<f32, CSSPixel, DevicePixel>::new(1.0),
      quirks_mode: QuirksMode::NoQuirks,
      prefers_color_scheme: PrefersColorScheme::Light,
      prefers_contrast: stylo::queries::values::PrefersContrast::NoPreference,
      prefers_reduced_motion: stylo::queries::values::PrefersReducedMotion::NoPreference,
      prefers_reduced_transparency:
        stylo::queries::values::PrefersReducedTransparency::NoPreference,
      primary_pointer_capabilities: PointerCapabilities::default(),
      all_pointer_capabilities: PointerCapabilities::default(),
    },
  )
}

/// A `style()` subject holding fixed, unregistered custom properties.
struct Fixed(CustomPropertiesMap);

impl Fixed {
  fn new(properties: &[(&str, &str)]) -> Self {
    let mut map = CustomPropertiesMap::default();
    for (name, value) in properties {
      map.insert(
        &Name::from(*name),
        ComputedRegisteredValue::universal(Arc::new(variable_value(value))),
      );
    }
    Self(map)
  }
}

impl StyleQuerySubject for Fixed {
  fn exists(&self, _: &Context) -> bool {
    true
  }

  fn custom_property<'a>(
    &'a self,
    _: &'a Context,
    _: &PropertyDescriptors,
    name: &Name,
  ) -> Option<&'a ComputedRegisteredValue> {
    self.0.get(name)
  }

  fn inherited_custom_property<'a>(
    &'a self,
    _: &'a Context,
    _: &PropertyDescriptors,
    _: &Name,
  ) -> Option<Option<&'a ComputedRegisteredValue>> {
    Some(None)
  }

  fn substitution_functions(&self, _: &Context) -> ComputedSubstitutionFunctions {
    ComputedSubstitutionFunctions::default()
  }
}

/// Evaluates `css` as an `<if-condition>` against `subject` on an 800 × 600
/// screen.
fn evaluate(css: &str, subject: &Fixed) -> bool {
  let parsed = condition(css).unwrap_or_else(|| panic!("`{css}` must parse"));
  let stylist = Stylist::new(device(), QuirksMode::NoQuirks);
  Context::for_container_query_evaluation(
    stylist.device(),
    Some(&stylist),
    None,
    ContainerSizeQuery::none(),
    &DummyElementContext,
    |context| {
      parsed.matches(
        context,
        subject,
        &url_data(),
        &mut AttributeTracker::new_dummy(),
      )
    },
  )
}

#[test]
fn media_and_supports_tests_evaluate_without_an_element() {
  let none = Fixed::new(&[]);
  for (css, expected) in [
    ("else", true),
    ("media(width > 700px)", true),
    ("media(width > 900px)", false),
    ("media(max-width: 1px)", false),
    ("media((orientation: landscape) and (height = 600px))", true),
    ("media(screen)", false),
    ("supports(display: flex)", true),
    ("supports(display: linear)", true),
    ("supports(display: table-cell)", false),
    ("supports(not (display: nope))", true),
    ("supports(selector(a > b))", true),
    ("supports(display)", false),
  ] {
    assert_eq!(evaluate(css, &none), expected, "`{css}`");
  }
}

#[test]
fn boolean_logic_is_three_valued() {
  let none = Fixed::new(&[]);
  for (css, expected) in [
    // unknown(…) is <general-enclosed>: unknown, and false at the top.
    ("unknown(1)", false),
    ("not unknown(1)", false),
    ("unknown(1) or media(width > 1px)", true),
    ("unknown(1) or media(width < 1px)", false),
    ("unknown(1) and media(width < 1px)", false),
    ("unknown(1) and media(width > 1px)", false),
    ("not (unknown(1) and media(width < 1px))", true),
    ("not (unknown(1) or media(width > 1px))", false),
    ("(media(width > 1px))", true),
    ("not media(width > 1px)", false),
  ] {
    assert_eq!(evaluate(css, &none), expected, "`{css}`");
  }
}

#[test]
fn style_tests_evaluate_against_the_subject() {
  let subject = Fixed::new(&[("x", "3"), ("y", "blue"), ("n", "5")]);
  for (css, expected) in [
    ("style(--x)", true),
    ("style(--missing)", false),
    ("style(--x: 3)", true),
    ("style(--x: 4)", false),
    ("style(--x: calc(1 + 2))", false),
    ("style(--y: blue)", true),
    ("style(not (--y: red))", true),
    ("style((--x: 3) and (--y: blue))", true),
    ("style((--x: 4) or (--y: blue))", true),
    ("style(--missing: initial)", true),
    ("style(--x: initial)", false),
    ("style(--x: revert)", false),
    ("style(--n > 4)", true),
    ("style(4 < --n <= 5)", true),
    ("style(--n = --x)", false),
    ("style(10px > 3px)", true),
    ("style(3px > 3)", false),
    ("style(color: red)", false),
  ] {
    assert_eq!(evaluate(css, &subject), expected, "`{css}`");
  }
}

#[test]
fn a_style_test_depends_on_the_font_size_only_to_compute_a_length() {
  const LENGTH: &str = "@property --len { syntax: \"<length>\"; inherits: false; \
                        initial-value: 0px; }";
  for (declarations, expected) in [
    // An unregistered value compares as tokens.
    (
      "--x: 1em; --f: if(style(--x: 1em): 12px; else: 14px)",
      "12px",
    ),
    (
      "--x: 2em; --f: if(style(--x: 1em): 12px; else: 14px)",
      "14px",
    ),
    (
      "--x: 1em; --len: 5px; --f: if(style((--x: 1em) and (--len: 5px)): 12px; else: 14px)",
      "12px",
    ),
    (
      "--x: 1em; --f: if(style((--x: 1em) and (1px < 2px)): 12px; else: 14px)",
      "12px",
    ),
    // media() and supports() do not read this element's font.
    ("--f: if(media(width > 1em): 12px; else: 14px)", "12px"),
    ("--f: if(supports(width: 1em): 12px; else: 14px)", "12px"),
    // A range computes the value of a custom property, which here has no unit
    // of the font or is registered.
    (
      "--x: 5px; --f: if(style(--x > 1px): 12px; else: 14px)",
      "12px",
    ),
    (
      "--y: 5px; --x: var(--y); --f: if(style(1px < --x < 4px): 12px; else: 14px)",
      "14px",
    ),
    (
      "--len: 5px; --f: if(style(--len > 1px): 12px; else: 14px)",
      "12px",
    ),
    // These compute a length against the font size that depends on them.
    (
      "--len: 16px; --f: if(style(--len: 1em): 12px; else: 14px)",
      "16px",
    ),
    ("--f: if(style(1em > 1px): 12px; else: 14px)", "16px"),
    (
      "--f: if(style(calc(1px + 1em) > 1px): 12px; else: 14px)",
      "16px",
    ),
    (
      "--x: 1em; --f: if(style(--x > 1px): 12px; else: 14px)",
      "16px",
    ),
    (
      "--x: 1em; --f: if(style(1px < --x): 12px; else: 14px)",
      "16px",
    ),
    (
      "--x: 1em; --f: if(style(1px < 2px < --x): 12px; else: 14px)",
      "16px",
    ),
    (
      "--y: 1em; --x: var(--y); --f: if(style(--x > 1px): 12px; else: 14px)",
      "16px",
    ),
    (
      "--len: 1em; --f: if(style(--len > 1px): 12px; else: 14px)",
      "16px",
    ),
  ] {
    assert_eq!(
      computed(
        LENGTH,
        &format!("{declarations}; font-size: var(--f)"),
        "font-size"
      ),
      expected,
      "`{declarations}`"
    );
  }
  // The property that holds the if() may itself be registered.
  assert_eq!(
    computed(
      "@property --f { syntax: \"<length>\"; inherits: false; initial-value: 0px; }",
      "--x: 1em; --f: if(style(--x: 1em): 12px; else: 14px); font-size: var(--f)",
      "font-size"
    ),
    "12px"
  );
}

fn assert_computed_in_both_orders(
  sheet: &str,
  declarations: &[&str],
  property: &str,
  expected: &str,
) {
  let mut declarations = declarations.to_vec();
  for _ in 0..2 {
    let text = declarations.join("; ");
    assert_eq!(computed(sheet, &text, property), expected, "`{text}`");
    declarations.reverse();
  }
}

#[test]
fn a_range_that_reads_its_own_property_through_a_value_is_a_cycle() {
  assert_computed_in_both_orders(
    "",
    &[
      "--x: --f",
      "--f: if(style(--x > 1px): 12px; else: 14px)",
      "width: var(--f, 20px)",
    ],
    "width",
    "20px",
  );
}

#[test]
fn a_range_that_reads_its_own_property_through_var_is_a_cycle() {
  assert_computed_in_both_orders(
    "",
    &[
      "--a: --f",
      "--f: if(style(var(--a) > 1px): 12px; else: 14px)",
      "width: var(--f, 20px)",
    ],
    "width",
    "20px",
  );
}

#[test]
fn a_range_operand_left_as_var_that_names_its_own_property_is_a_cycle() {
  assert_computed_in_both_orders(
    "",
    &[
      "--a: --f",
      "--f: if(style((var(--a) > 1px) or (--q: var(--missing))): 12px; else: 14px)",
      "width: var(--f, 20px)",
    ],
    "width",
    "20px",
  );
}

#[test]
fn a_range_that_reads_its_own_property_through_several_values_is_a_cycle() {
  assert_computed_in_both_orders(
    "",
    &[
      "--x: --y",
      "--y: --f",
      "--f: if(style(--x > 1px): 12px; else: 14px)",
      "width: var(--f, 20px)",
    ],
    "width",
    "20px",
  );
}

#[test]
fn a_range_follows_names_to_a_value_in_every_declaration_order() {
  let width = "width: var(--z, 20px)";
  let test = "--z: if(style(--x > 1px): 12px; else: 14px)";
  for declarations in [
    &["--x: --y", "--y: 5px", test, width][..],
    &["--x: --y", test, "--y: 5px", width],
    &["--y: 5px", "--x: --y", test, width],
    &["--x: --y", "--y: var(--w)", "--w: 5px", test, width],
    &["--x: --y", "--w: 5px", test, "--y: var(--w)", width],
    &["--w: 5px", test, "--x: --y", "--y: var(--w)", width],
    &["--y: var(--w)", "--x: --y", test, "--w: 5px", width],
  ] {
    assert_computed_in_both_orders("", declarations, "width", "12px");
  }
}

#[test]
fn a_range_that_follows_a_name_to_a_font_relative_length_depends_on_the_font_size() {
  for condition in [
    "--x > 1px",
    "1px < --x",
    "(var(--x) > 1px) or (--q: var(--missing))",
  ] {
    let test = format!("--f: if(style({condition}): 12px; else: 14px)");
    for values in [
      &["--x: 1em"][..],
      &["--x: --y", "--y: 1em"],
      &["--x: --y", "--y: var(--w)", "--w: 1em"],
    ] {
      let mut declarations = values.to_vec();
      declarations.extend([test.as_str(), "font-size: var(--f)"]);
      assert_computed_in_both_orders("", &declarations, "font-size", "16px");
    }
  }
  for values in [&["--x: 1em"][..], &["--x: --y", "--y: 1em"]] {
    let mut declarations = values.to_vec();
    declarations.push("font-size: if(style(--x > 1px): 12px; else: 14px)");
    assert_computed_in_both_orders("", &declarations, "font-size", "12px");
  }
}

#[test]
fn a_range_in_font_size_follows_a_name_to_a_value_that_is_substituted() {
  assert_computed_in_both_orders(
    "",
    &[
      "--x: --f",
      "--f: var(--g)",
      "--g: 5px",
      "font-size: if(style(--x > 1px): 12px; else: 14px)",
    ],
    "font-size",
    "12px",
  );
}

const APPLIES_DIRECTION_EARLY: &str = "@property --len { syntax: \"<length>\"; inherits: false; \
                                       initial-value: 0px; }";

#[test]
fn a_range_in_a_property_applied_early_follows_names_to_unresolved_values() {
  for (condition, expected) in [
    ("--x > 1px", "rtl"),
    ("--x > 9px", "ltr"),
    ("(var(--x) > 1px) or (--q: var(--missing))", "rtl"),
  ] {
    assert_computed_in_both_orders(
      APPLIES_DIRECTION_EARLY,
      &[
        "--len: 1lh",
        "--x: --f",
        "--f: var(--g)",
        "--g: if(style((--len) or (2px > 1px)): 5px; else: 6px)",
        &format!("direction: if(style({condition}): rtl; else: ltr)"),
      ],
      "direction",
      expected,
    );
  }
}

#[test]
fn a_cycle_through_a_value_is_false_in_a_property_applied_early() {
  for condition in ["--x > 1px", "(var(--x) > 1px) or (--q: var(--missing))"] {
    let f =
      format!("--f: if(style((--len) or (2px > 1px)): if(style({condition}): 12px; else: 14px))");
    let declarations = [
      "--len: 1lh",
      "--x: --f",
      &f,
      "direction: if(style(--x > 13px): rtl; else: ltr)",
      "width: var(--f, 20px)",
    ];
    assert_computed_in_both_orders(APPLIES_DIRECTION_EARLY, &declarations, "direction", "rtl");
    assert_computed_in_both_orders(APPLIES_DIRECTION_EARLY, &declarations, "width", "20px");
  }
}

#[test]
fn a_var_left_in_a_test_is_a_cycle_in_a_property_applied_early() {
  for condition in [
    "(var(--f) > 1px) or (--q: var(--missing))",
    "(var(--x) > 1px) or (--q: var(--missing))",
    "--q: var(--f)",
  ] {
    let f =
      format!("--f: if(style((--len) or (2px > 1px)): if(style({condition}): 12px; else: 14px))");
    let declarations = [
      "--len: 1lh",
      "--x: var(--f)",
      &f,
      "direction: if(style(--f > 13px): rtl; else: ltr)",
      "width: var(--f, 20px)",
    ];
    assert_computed_in_both_orders(APPLIES_DIRECTION_EARLY, &declarations, "direction", "rtl");
    assert_computed_in_both_orders(APPLIES_DIRECTION_EARLY, &declarations, "width", "20px");
  }
}

#[test]
fn names_that_only_name_each_other_have_no_value_in_a_range() {
  assert_computed_in_both_orders(
    "",
    &[
      "--x: --y",
      "--y: --x",
      "--z: if(style(--x > 1px): 12px; else: 14px)",
      "width: var(--z, 20px)",
    ],
    "width",
    "14px",
  );
}

#[test]
fn a_test_for_a_value_does_not_follow_a_name() {
  assert_computed_in_both_orders(
    "",
    &[
      "--x: --f",
      "--f: if(style(--x: --f): 12px; else: 14px)",
      "width: var(--f, 20px)",
    ],
    "width",
    "12px",
  );
}

// ---------------------------------------------------------------------------
// Tree-counting functions.

fn parse<T: Parse>(css: &str, parsing_mode: ParsingMode) -> Result<T, ()> {
  let url_data = url_data();
  let context = ParserContext::new(
    Origin::Author,
    &url_data,
    Some(CssRuleType::Style),
    parsing_mode,
    QuirksMode::NoQuirks,
    Default::default(),
    None,
    None,
    AttrTaint::default(),
  );
  CssParser::new(css)
    .parse_entirely(|input| T::parse(&context, input))
    .map_err(|_| ())
}

#[test]
fn tree_counting_functions_are_enabled() {
  for css in [
    "sibling-index()",
    "sibling-count()",
    "calc(sibling-index() - 1)",
  ] {
    assert!(
      parse::<Integer>(css, ParsingMode::DEFAULT).is_ok(),
      "<integer> `{css}`"
    );
  }
  for css in [
    "calc(10px * sibling-index())",
    "calc(1px * sibling-count())",
  ] {
    assert!(
      parse::<Length>(css, ParsingMode::DEFAULT).is_ok(),
      "<length> `{css}`"
    );
  }
  for (name, value) in [
    ("width", "calc(10px * sibling-index())"),
    ("opacity", "calc(1 / sibling-count())"),
    ("z-index", "sibling-index()"),
  ] {
    assert!(declaration(name, value).is_ok(), "`{name}: {value}`");
  }
  // Arguments are not accepted.
  assert!(parse::<Integer>("sibling-index(1)", ParsingMode::DEFAULT).is_err());
}

#[test]
fn tree_counting_functions_stay_out_of_media_queries() {
  assert!(parse::<Length>(
    "calc(10px * sibling-index())",
    ParsingMode::MEDIA_QUERY_CONDITION
  )
  .is_err());
}

// ---------------------------------------------------------------------------
// Reachability of `if()` in container style queries.

#[test]
fn container_style_queries_stay_unreachable_from_a_stylesheet() {
  // `if` is now a substitution function a `<style-range>` value may name,
  // so `@container style(if(else: 1) > 0)` would parse as a container
  // condition. The `@container` rule is gecko-only in
  // `stylesheets/rule_parser.rs` and style queries are behind
  // `layout.css.style-queries.enabled` (false), so no stylesheet reaches it:
  // the rule is dropped.
  use stylo::shared_lock::SharedRwLock;
  use stylo::stylesheets::{AllowImportRules, StylesheetContents};
  let lock = SharedRwLock::new();
  let contents = StylesheetContents::from_str(
    "@container style(if(else: 1) > 0) { a { color: red } }
         @container style(--x: if(else: 1)) { a { color: red } }
         a { color: blue }",
    url_data(),
    Origin::Author,
    &lock,
    None,
    None,
    QuirksMode::NoQuirks,
    AllowImportRules::Yes,
    None,
  );
  let guard = lock.read();
  assert_eq!(
    contents.rules(&guard).len(),
    1,
    "only the style rule is kept"
  );
}
