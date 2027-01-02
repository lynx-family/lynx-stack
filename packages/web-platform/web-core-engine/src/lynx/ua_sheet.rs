// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The main-thread Lynx UA cascade: the assembly of the one sheet a page
//! configuration ([`PageConfig`], through [`SheetConfig`]) selects, and the
//! parsed sheets the process keeps.
//!
//! Each tag's own rules live with that tag. Here are the rules that open the
//! sheet (the base block shared by every box tag, the `defaultDisplayLinear`
//! and `defaultOverflowVisible` variants, `page`, `wrapper`) and the order all
//! of them land in. [`super::blur_view`] has no rules of its own: a blur view is
//! a container and nothing more.
//!
//! # HTML's rules under the Lynx tags'
//!
//! Under web-core a page has two sheets of defaults: the browser's UA sheet,
//! and web-elements' CSS, which is author origin and so outranks every UA
//! rule. This sheet is one origin for both, so it keeps that order by
//! specificity: every HTML rule has its selector inside `:where()`, and every
//! Lynx rule names a tag. A `<view popover>` therefore keeps its Lynx
//! `display` against `[popover]`'s `display: none`, as it does in a browser
//! under web-elements' `x-view` rule.
//!
//! Among themselves the HTML rules rank by source order alone, and the sheet
//! orders them as HTML's own precedence. The one pair in reverse order,
//! `dialog:modal` before `[popover]`, writes the same values for every
//! property both declare, so no element can tell.
//!
//! This is a cascade layer written by hand: an `@layer` in a UA sheet trips
//! Stylo's rule tree, whose root node carries an unlayered UA rule's
//! priority, so the first layered rule under it fails its ordering assertion.
//!
//! The font of a card is the host's: `--lynx-host-font-family`, web-core's name
//! for the `font-family` around the view, which `host_font_family_sheet` sets on
//! `page` and which is `sans-serif` when no host names one. Without
//! `enableCSSInheritance` every `text` starts from that font again, whatever the
//! boxes above it have, as in web-core. A text nested in a text, also through an
//! `inline-text`, an `inline-truncation` or a `wrapper`, has the font of the text
//! around it, as in native Lynx; in web-core it has the host's.
//!
//! A `dialog` whose `open` is `"false"` is closed, because this engine's
//! `__SetAttribute` stringifies `false` and web-core removes an attribute
//! whose value is `"false"` before its CSS sees it.
//!
//! Order within the Lynx rules is mostly documentation, with one exception:
//! [`super::image`]'s and [`super::lynx_svg`]'s child suppression ties on
//! specificity with the container tags' `display` rules, so it wins only by
//! being assembled last. Those modules'
//! `nothing_inside_an_image_generates_a_box` and
//! `nothing_inside_an_svg_generates_a_box` are the tripwires for it.

use std::fmt::Write;
use std::sync::{LazyLock, Mutex};

use crate::link::html::dialog::DIALOG_TAG;
use crate::link::html::{dialog, popover};
use crate::link::{ToCss, UserAgentStylesheet, parse_font_family};
use crate::lynx::page::config::STANDARD_PAGE_CONFIG;
use crate::lynx::page::tag::{INPUT_TAGS, SVG_TAG, TEXTAREA_TAGS};
use rustc_hash::FxHashMap;

use super::blur_view::{BLUR_VIEW_TAG, X_BLUR_VIEW_TAG};
use super::refresh_view::{REFRESH_FOOTER_TAG, REFRESH_HEADER_TAG};
use super::swiper::{SWIPER_ITEM_TAG, SWIPER_TAG};
use super::viewpager::{VIEWPAGER_ITEM_TAG, VIEWPAGER_TAG, X_VIEWPAGER_ITEM_TAG, X_VIEWPAGER_TAG};
use super::{
  PageConfig, frame, image, list, lynx_svg, overlay, raw_text, refresh_view, scroll_container,
  scroll_coordinator, swiper, text, text_field, video, viewpager,
};

const CSS_INHERITANCE_RULES: &str = "\
view > text, view > wrapper, view > wrapper > text { color: inherit; text-decoration: inherit; }
";

const HOST_FONT_RULES: &str = "\
text { font-family: var(--lynx-host-font-family, sans-serif); }
text > text, text > wrapper > text, inline-text > text, inline-text > wrapper > text, inline-truncation > text, inline-truncation > wrapper > text { font-family: inherit; }
";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SheetConfig {
  pub(crate) default_display_linear: bool,
  pub(crate) default_overflow_visible: bool,
  pub(crate) enable_css_inheritance: bool,
}

impl SheetConfig {
  pub(crate) const STANDARD: Self = Self::of(STANDARD_PAGE_CONFIG);

  pub(crate) const OVERFLOW_CLIPPED: Self = Self {
    default_overflow_visible: false,
    ..Self::STANDARD
  };

  #[must_use]
  pub const fn of(config: PageConfig) -> Self {
    let PageConfig {
      default_display_linear,
      default_overflow_visible,
      enable_css_selector: _,
      enable_css_inheritance,
    } = config;
    Self {
      default_display_linear,
      default_overflow_visible,
      enable_css_inheritance,
    }
  }

  #[must_use]
  pub(crate) const fn block_display(self) -> &'static str {
    if self.default_display_linear {
      "linear"
    } else {
      "flex"
    }
  }

  #[must_use]
  pub(crate) const fn inheritance_rules(self) -> &'static str {
    if self.enable_css_inheritance {
      CSS_INHERITANCE_RULES
    } else {
      HOST_FONT_RULES
    }
  }
}

fn write_common_rules(config: SheetConfig, out: &mut String) {
  let component_tags = format!(
    "{VIEWPAGER_TAG}, {X_VIEWPAGER_TAG}, {VIEWPAGER_ITEM_TAG}, {X_VIEWPAGER_ITEM_TAG}, \
         {SWIPER_TAG}, {SWIPER_ITEM_TAG}, {REFRESH_HEADER_TAG}, {REFRESH_FOOTER_TAG}, {}",
    scroll_coordinator::TAGS.join(", ")
  );
  let text_fields = INPUT_TAGS
    .iter()
    .chain(&TEXTAREA_TAGS)
    .copied()
    .collect::<Vec<_>>()
    .join(", ");
  let _ = writeln!(
    out,
    "page, view, scroll-view, list, list-item, {component_tags}, {BLUR_VIEW_TAG}, {X_BLUR_VIEW_TAG}, \
         {text_fields}, text, image, {SVG_TAG}, video, frame {{ box-sizing: border-box; border-width: 0; border-style: solid; \
         position: relative; overflow: clip; min-width: 0; min-height: 0; }}"
  );
  if config.default_display_linear {
    let _ = writeln!(
      out,
      "page, view, list-item, {component_tags}, {BLUR_VIEW_TAG}, \
             {X_BLUR_VIEW_TAG} {{ display: linear; }}"
    );
  }
  if config.default_overflow_visible {
    let _ = writeln!(
      out,
      "view, {BLUR_VIEW_TAG}, {X_BLUR_VIEW_TAG} {{ overflow: visible; }}"
    );
  }
  out.push_str(
    "page { width: 100%; height: 100%; flex-direction: column; \
         font-family: var(--lynx-host-font-family, sans-serif); }\n\
         wrapper { display: contents; }\n",
  );
}

pub(super) const KEPT: [SheetConfig; 2] = [SheetConfig::STANDARD, SheetConfig::OVERFLOW_CLIPPED];

#[must_use]
pub(super) fn ua_stylesheet(config: SheetConfig) -> String {
  let mut sheet = String::new();
  write_common_rules(config, &mut sheet);
  let block = config.block_display();
  let _ = write!(
    sheet,
    "{scrollers}\
         {list_hosts}\
         {list_initial_index}\
         {list_cells}\
         {list_snapping}\
         {list_types}\
         {pagers}\
         {swiper_boxes}\
         {swiper_animations}\
         {refresh_view_boxes}\
         {refresh_pulls}\
         {coordinator_hosts}\
         {coordinator_scrolling}\
         {coordinator_roles}\
         {coordinator_raised_headers}\
         :where({DIALOG_TAG}) {{ display: {block}; }}\n\
         {dialogs}\
         {popovers}\
         :where({DIALOG_TAG}:popover-open) {{ display: {block}; }}\n\
         {overlay_hosts}\
         {overlay_children}\
         {text_field_rules}\
         {text}\
         {EDITING_HOST_RULE}\n\
         {inheritance}\
         {carriers}\
         {frames}\
         {images}\
         {svgs}\
         {videos}",
    scrollers = scroll_container::UA_RULES,
    list_hosts = list::HOST_UA_RULES,
    list_initial_index = list::INITIAL_INDEX_UA_RULES,
    list_cells = list::CELL_UA_RULES,
    list_snapping = list::SNAP_UA_RULES,
    list_types = list::TYPE_UA_RULES,
    pagers = viewpager::UA_RULES,
    swiper_boxes = swiper::BOX_UA_RULES,
    swiper_animations = swiper::ANIMATION_UA_RULES,
    refresh_view_boxes = refresh_view::BOX_UA_RULES,
    refresh_pulls = refresh_view::PULL_UA_RULES,
    coordinator_hosts = scroll_coordinator::HOST_UA_RULES,
    coordinator_scrolling = scroll_coordinator::SCROLL_UA_RULES,
    coordinator_roles = scroll_coordinator::ROLE_UA_RULES,
    coordinator_raised_headers = scroll_coordinator::RAISED_HEADER_UA_RULES,
    dialogs = dialog::UA_RULES,
    popovers = popover::UA_RULES,
    overlay_hosts = overlay::HOST_UA_RULES,
    overlay_children = overlay::CHILD_UA_RULES,
    text_field_rules = text_field::UA_RULES,
    text = text::UA_RULES,
    inheritance = config.inheritance_rules(),
    carriers = raw_text::UA_RULES.as_str(),
    frames = frame::UA_RULES,
    images = image::UA_RULES,
    svgs = lynx_svg::UA_RULES,
    videos = video::UA_RULES,
  );
  sheet
}

const MAX_CACHED_HOST_FONT_SHEETS: usize = 16;

static HOST_FONT_SHEETS: LazyLock<Mutex<FxHashMap<String, UserAgentStylesheet>>> =
  LazyLock::new(|| Mutex::new(FxHashMap::default()));

#[must_use]
pub fn host_font_family_sheet(css: &str) -> Option<UserAgentStylesheet> {
  let families = parse_font_family(css)?.to_css_string();
  if families == "sans-serif" {
    return None;
  }
  if let Ok(cache) = HOST_FONT_SHEETS.lock()
    && let Some(sheet) = cache.get(&families)
  {
    return Some(sheet.clone());
  }
  let sheet =
    UserAgentStylesheet::parse(&format!("page {{ --lynx-host-font-family: {families}; }}"));
  if let Ok(mut cache) = HOST_FONT_SHEETS.lock() {
    if cache.len() >= MAX_CACHED_HOST_FONT_SHEETS {
      cache.clear();
    }
    cache.insert(families, sheet.clone());
  }
  Some(sheet)
}

pub(super) const EDITING_HOST_RULE: &str =
  "[contenteditable]:not([contenteditable=\"false\" i]) { white-space: pre-wrap; }";

#[cfg(test)]
mod tests {
  use crate::link::ToCss as _;
  use crate::link::stylo::computed_values::{box_sizing, flex_direction, position};
  use crate::link::stylo::values::computed::{
    BorderStyle, CSSPixelLength, Display, Overflow, Size,
  };

  use super::super::overlay::{OVERLAY_TAG, X_OVERLAY_TAG};
  use super::super::test_support::{
    TestDocument as _, child, document, element_under, overflow, style_of, with_config,
  };
  use super::super::{LynxDocument, PageConfig};
  use super::{
    BLUR_VIEW_TAG, DIALOG_TAG, HOST_FONT_RULES, REFRESH_FOOTER_TAG, REFRESH_HEADER_TAG, SVG_TAG,
    SWIPER_ITEM_TAG, SWIPER_TAG, SheetConfig, VIEWPAGER_ITEM_TAG, VIEWPAGER_TAG, X_BLUR_VIEW_TAG,
    X_VIEWPAGER_ITEM_TAG, X_VIEWPAGER_TAG, host_font_family_sheet, ua_stylesheet,
    write_common_rules,
  };
  use crate::lynx::scroll_coordinator::{
    SCROLL_COORDINATOR_HEADER_TAG, SCROLL_COORDINATOR_SLOT_DRAG_TAG, SCROLL_COORDINATOR_SLOT_TAG,
    SCROLL_COORDINATOR_TAG, SCROLL_COORDINATOR_TOOLBAR_TAG, X_FOLDVIEW_HEADER_TAG,
    X_FOLDVIEW_SLOT_DRAG_TAG, X_FOLDVIEW_SLOT_TAG, X_FOLDVIEW_TAG, X_FOLDVIEW_TOOLBAR_TAG,
  };

  fn ua_stylesheet_for(config: PageConfig) -> String {
    ua_stylesheet(SheetConfig::of(config))
  }

  const CONTAINER_TAGS: [&str; 17] = [
    "page",
    "view",
    "scroll-view",
    "list",
    "list-item",
    VIEWPAGER_TAG,
    X_VIEWPAGER_TAG,
    VIEWPAGER_ITEM_TAG,
    X_VIEWPAGER_ITEM_TAG,
    SWIPER_TAG,
    SWIPER_ITEM_TAG,
    SCROLL_COORDINATOR_TAG,
    X_FOLDVIEW_TAG,
    SCROLL_COORDINATOR_SLOT_DRAG_TAG,
    X_FOLDVIEW_SLOT_DRAG_TAG,
    BLUR_VIEW_TAG,
    X_BLUR_VIEW_TAG,
  ];

  fn containers(document: &mut LynxDocument) -> Vec<crate::link::NodeId> {
    CONTAINER_TAGS
      .iter()
      .map(|tag| {
        if *tag == "page" {
          document.document_element().id()
        } else {
          child(document, tag, "")
        }
      })
      .collect()
  }

  #[test]
  fn the_ua_sheet_gives_every_container_tag_lynx_defaults() {
    let mut document = document();
    let containers = containers(&mut document);
    document.layout();

    for (tag, container) in CONTAINER_TAGS.iter().zip(containers) {
      let style = style_of(&document, container);
      assert_eq!(*style.get_box_sizing(), box_sizing::T::BorderBox, "{tag}");
      assert_eq!(*style.get_display(), Display::Linear, "{tag}");
    }
  }

  fn px(size: &Size) -> Option<f32> {
    match size {
      Size::LengthPercentage(length) => length.0.to_length().map(CSSPixelLength::px),
      _ => None,
    }
  }

  #[test]
  fn every_box_tag_gets_the_web_elements_common_block() {
    let mut document = with_config(PageConfig {
      default_overflow_visible: false,
      ..PageConfig::default()
    });
    let mut boxes = containers(&mut document);
    boxes.push(child(&mut document, "text", ""));
    boxes.push(child(&mut document, "image", ""));
    boxes.push(child(&mut document, SVG_TAG, ""));
    boxes.push(child(&mut document, "frame", ""));
    document.layout();

    for (tag, element) in CONTAINER_TAGS
      .iter()
      .chain(&["text", "image", SVG_TAG, "frame"])
      .zip(boxes)
    {
      let style = style_of(&document, element);
      assert_eq!(*style.get_box_sizing(), box_sizing::T::BorderBox, "{tag}");
      let border = style.get_border();
      for (side_style, side_width) in [
        (
          *border.get_border_top_style(),
          border.get_border_top_width(),
        ),
        (
          *border.get_border_right_style(),
          border.get_border_right_width(),
        ),
        (
          *border.get_border_bottom_style(),
          border.get_border_bottom_width(),
        ),
        (
          *border.get_border_left_style(),
          border.get_border_left_width(),
        ),
      ] {
        assert_eq!(side_style, BorderStyle::Solid, "{tag}");
        assert_eq!(side_width.0.to_px(), 0, "{tag}");
      }
      assert_eq!(
        *style.get_box().get_position(),
        position::T::Relative,
        "{tag}"
      );
      assert_eq!(px(style.get_min_width()), Some(0.0), "{tag}");
      assert_eq!(px(style.get_min_height()), Some(0.0), "{tag}");
    }
  }

  #[test]
  fn the_common_block_is_author_overridable() {
    let mut document = document();
    let view = child(
      &mut document,
      "view",
      "border-width: 2px; position: absolute; min-width: 10px; overflow: hidden",
    );
    document.layout();

    let style = style_of(&document, view);
    assert_eq!(
      *style.get_border().get_border_top_style(),
      BorderStyle::Solid
    );
    assert_eq!(style.get_border().get_border_top_width().0.to_px(), 2);
    assert_eq!(*style.get_box().get_position(), position::T::Absolute);
    assert_eq!(px(style.get_min_width()), Some(10.0));
    assert_eq!(
      overflow(&document, view),
      (Overflow::Hidden, Overflow::Hidden)
    );
  }

  fn font_of(document: &LynxDocument, node: crate::link::NodeId) -> String {
    style_of(document, node)
      .get_font()
      .get_font_family()
      .to_css_string()
  }

  fn hosted(enable_css_inheritance: bool, host: Option<&str>) -> LynxDocument {
    let mut document = with_config(PageConfig {
      enable_css_inheritance,
      ..PageConfig::default()
    });
    if let Some(host) = host {
      let sheet = host_font_family_sheet(host).expect("a font-family value");
      document.add_user_agent_stylesheet(&sheet);
    }
    document
  }

  #[test]
  fn the_default_font_family_is_inherited_and_author_overridable() {
    for (host, default) in [(None, "sans-serif"), (Some("Host, serif"), "Host, serif")] {
      for inheritance in [false, true] {
        let mut document = hosted(inheritance, host);
        let page = document.document_element().id();
        let view = child(&mut document, "view", "");
        let text = element_under(&mut document, view, "text", "");
        document.layout();
        for node in [page, view, text] {
          assert_eq!(font_of(&document, node), default);
        }

        document.add_adopted_stylesheet("page { font-family: system-ui; }");
        document.layout();
        for node in [page, view] {
          assert_eq!(font_of(&document, node), "system-ui");
        }
        let of_text = if inheritance { "system-ui" } else { default };
        assert_eq!(font_of(&document, text), of_text);
      }
    }
  }

  #[test]
  fn a_text_has_the_font_of_its_view_under_css_inheritance_alone() {
    for (inheritance, expected) in [(false, "Host, serif"), (true, "monospace")] {
      let mut document = hosted(inheritance, Some("Host, serif"));
      let view = child(&mut document, "view", "font-family: monospace");
      let plain = element_under(&mut document, view, "text", "");
      let wrapper = element_under(&mut document, view, "wrapper", "");
      let in_wrapper = element_under(&mut document, wrapper, "text", "");
      document.layout();
      assert_eq!(font_of(&document, view), "monospace");
      for text in [plain, in_wrapper] {
        assert_eq!(font_of(&document, text), expected);
      }
    }
  }

  #[test]
  fn an_authored_font_family_of_a_text_wins_over_the_host_font() {
    let mut document = hosted(false, Some("Host"));
    document.add_adopted_stylesheet("text { font-family: cursive; }");
    let ruled = child(&mut document, "text", "");
    let inline = child(&mut document, "text", "font-family: fantasy");
    document.layout();
    assert_eq!(font_of(&document, ruled), "cursive");
    assert_eq!(font_of(&document, inline), "fantasy");
  }

  #[test]
  fn what_is_nested_in_a_text_has_the_font_of_that_text() {
    for inheritance in [false, true] {
      let mut document = hosted(inheritance, Some("Host"));
      let view = child(&mut document, "view", "font-family: monospace");
      let text = element_under(&mut document, view, "text", "font-family: fantasy");
      let wrapper = element_under(&mut document, text, "wrapper", "");
      let mut nested = vec![
        element_under(&mut document, text, "text", ""),
        element_under(&mut document, wrapper, "text", ""),
      ];
      let mut own = vec![element_under(
        &mut document,
        text,
        "text",
        "font-family: cursive",
      )];
      for tag in ["inline-text", "inline-truncation"] {
        let inline = element_under(&mut document, text, tag, "");
        let wrapper = element_under(&mut document, inline, "wrapper", "");
        nested.push(inline);
        for parent in [inline, wrapper] {
          nested.push(element_under(&mut document, parent, "text", ""));
          own.push(element_under(
            &mut document,
            parent,
            "text",
            "font-family: cursive",
          ));
        }
      }
      document.layout();
      for node in nested {
        assert_eq!(font_of(&document, node), "fantasy");
      }
      for node in own {
        assert_eq!(font_of(&document, node), "cursive");
      }
    }
  }

  #[test]
  fn a_host_font_is_a_font_family_value_and_nothing_else() {
    for text in [
      "",
      "inherit",
      "12px",
      "Host,",
      "Host; color: red",
      "Host } text { color: red",
      "var(--font)",
    ] {
      assert!(host_font_family_sheet(text).is_none(), "{text}");
    }
    for text in ["Noto Sans SC", r#""a } \"b\"; c", system-ui"#] {
      let mut document = hosted(false, Some(text));
      let node = child(&mut document, "text", "");
      document.layout();
      assert_eq!(font_of(&document, node), text);
    }
  }

  #[test]
  fn the_display_page_config_switch_reaches_every_container_tag_but_the_scrollers() {
    let mut document = with_config(PageConfig {
      default_display_linear: false,
      ..PageConfig::default()
    });
    let containers = containers(&mut document);
    document.layout();

    for (tag, container) in CONTAINER_TAGS.iter().zip(containers) {
      let style = style_of(&document, container);
      let expected = if matches!(*tag, "scroll-view" | "list") {
        Display::Linear
      } else {
        Display::Flex
      };
      assert_eq!(*style.get_display(), expected, "{tag}");
      assert_eq!(*style.get_box_sizing(), box_sizing::T::BorderBox, "{tag}");
    }
  }

  #[test]
  fn the_page_defaults_to_column_under_both_display_modes_and_allows_author_override() {
    for (linear, expected) in [(true, Display::Linear), (false, Display::Flex)] {
      let mut document = with_config(PageConfig {
        default_display_linear: linear,
        ..PageConfig::default()
      });
      let page = document.document_element().id();
      let view = child(&mut document, "view", "");
      document.layout();

      let style = style_of(&document, page);
      assert_eq!(*style.get_display(), expected);
      assert_eq!(*style.get_flex_direction(), flex_direction::T::Column);
      assert_eq!(
        *style_of(&document, view).get_flex_direction(),
        flex_direction::T::Row,
        "the root default does not change ordinary views"
      );

      document.add_adopted_stylesheet("page { flex-direction: row; }");
      document.layout();
      let style = style_of(&document, page);
      assert_eq!(*style.get_display(), expected);
      assert_eq!(*style.get_flex_direction(), flex_direction::T::Row);
    }
  }

  #[test]
  #[allow(clippy::float_cmp)]
  fn gradient_showcase_rectangles_resolve_against_the_page_width() {
    let mut document = with_config(PageConfig {
      default_display_linear: false,
      ..PageConfig::default()
    });
    let page = document.document_element().id();
    document.write_style(page, "width: 400px; height: 600px");
    let scroller = child(&mut document, "scroll-view", "");
    document.set_attribute(scroller, "scroll-orientation", "vertical");
    let area = element_under(
      &mut document,
      scroller,
      "view",
      "height: 480px; flex-direction: column",
    );
    let gradients: &[&[&str]] = &[
      &["linear-gradient(red, yellow)"],
      &[
        "linear-gradient(green 40%, yellow 30%, blue 70%)",
        "linear-gradient(green 40%, yellow 40%, blue 70%)",
      ],
      &[
        "radial-gradient(red, green)",
        "radial-gradient(circle at 100%, #333, #333 50%, #eee 75%, #333 75%)",
      ],
    ];
    let mut rectangles = Vec::new();
    let mut fills = Vec::new();
    for row in gradients {
      let rectangle = element_under(
        &mut document,
        area,
        "view",
        "margin: 5px; text-align: center; border: 1px solid red; width: 50%; height: 100px",
      );
      rectangles.push(rectangle);
      for gradient in *row {
        fills.push(element_under(
          &mut document,
          rectangle,
          "view",
          &format!("width: 50%; background-image: {gradient}"),
        ));
      }
    }
    document.layout();

    for node in [scroller, area] {
      let layout = document.rounded_layout(node).expect("a laid-out container");
      assert_eq!(layout.size.width, 400.0);
    }
    for rectangle in rectangles {
      let layout = document
        .rounded_layout(rectangle)
        .expect("a laid-out rectangle");
      assert_eq!((layout.size.width, layout.size.height), (200.0, 100.0));
    }
    for fill in fills {
      let layout = document.rounded_layout(fill).expect("a laid-out gradient");
      assert_eq!((layout.size.width, layout.size.height), (99.0, 98.0));
    }
  }

  #[test]
  fn the_display_page_config_switch_reaches_the_top_layer_tags() {
    for (linear, expected) in [(true, Display::Linear), (false, Display::Flex)] {
      let mut document = with_config(PageConfig {
        default_display_linear: linear,
        default_overflow_visible: false,
        ..PageConfig::default()
      });
      let shown = [
        (DIALOG_TAG, "open", expected),
        (OVERLAY_TAG, "visible", Display::Contents),
        (X_OVERLAY_TAG, "visible", Display::Contents),
      ]
      .map(|(tag, attribute, display)| {
        let element = child(&mut document, tag, "");
        document.set_attribute(element, attribute, "");
        (tag, element, display)
      });
      document.layout();

      for (tag, element, expected) in shown {
        let style = style_of(&document, element);
        assert_eq!(*style.get_display(), expected, "{tag}: linear {linear}");
        assert_eq!(*style.get_box_sizing(), box_sizing::T::ContentBox, "{tag}");
        assert_ne!(
          *style.get_box().get_position(),
          position::T::Relative,
          "{tag}"
        );
        assert_eq!(
          overflow(&document, element),
          (Overflow::Visible, Overflow::Visible),
          "{tag}: not clipped, whatever `defaultOverflowVisible` says"
        );
      }
    }
  }

  #[test]
  fn the_overflow_page_config_switch_skips_the_scrollers_and_the_page() {
    for (visible, expected) in [(true, Overflow::Visible), (false, Overflow::Clip)] {
      let mut document = with_config(PageConfig {
        default_overflow_visible: visible,
        ..PageConfig::default()
      });
      let views =
        ["view", BLUR_VIEW_TAG, X_BLUR_VIEW_TAG].map(|tag| (tag, child(&mut document, tag, "")));
      let scroller = child(&mut document, "scroll-view", "");
      let list = child(&mut document, "list", "");
      let pagers = [VIEWPAGER_TAG, X_VIEWPAGER_TAG].map(|tag| child(&mut document, tag, ""));
      let coordinators =
        [SCROLL_COORDINATOR_TAG, X_FOLDVIEW_TAG].map(|tag| child(&mut document, tag, ""));
      let leaves = [
        "text",
        "image",
        "frame",
        SWIPER_TAG,
        VIEWPAGER_ITEM_TAG,
        X_VIEWPAGER_ITEM_TAG,
        SWIPER_ITEM_TAG,
        REFRESH_HEADER_TAG,
        REFRESH_FOOTER_TAG,
        SCROLL_COORDINATOR_HEADER_TAG,
        X_FOLDVIEW_HEADER_TAG,
        SCROLL_COORDINATOR_TOOLBAR_TAG,
        X_FOLDVIEW_TOOLBAR_TAG,
        SCROLL_COORDINATOR_SLOT_TAG,
        X_FOLDVIEW_SLOT_TAG,
        SCROLL_COORDINATOR_SLOT_DRAG_TAG,
        X_FOLDVIEW_SLOT_DRAG_TAG,
      ]
      .map(|tag| (tag, child(&mut document, tag, "")));
      document.layout();

      assert_eq!(
        overflow(&document, document.document_element().id()),
        (Overflow::Clip, Overflow::Clip),
        "the page clips whatever the switch says: {visible}"
      );
      for (tag, view) in views {
        assert_eq!(
          overflow(&document, view),
          (expected, expected),
          "{tag}: {visible}"
        );
      }
      for (tag, leaf) in leaves {
        assert_eq!(
          overflow(&document, leaf),
          (Overflow::Clip, Overflow::Clip),
          "{tag} clips whatever the switch says: {visible}"
        );
      }
      for scroller in [scroller, list] {
        assert_eq!(
          overflow(&document, scroller),
          (Overflow::Hidden, Overflow::Scroll),
          "a scroller keeps its own axes whatever the switch says: {visible}"
        );
      }
      for pager in pagers {
        assert_eq!(
          overflow(&document, pager),
          (Overflow::Scroll, Overflow::Hidden),
          "a pager keeps its own axes whatever the switch says: {visible}"
        );
      }
      for coordinator in coordinators {
        assert_eq!(
          overflow(&document, coordinator),
          (Overflow::Hidden, Overflow::Scroll),
          "a coordinator keeps its own axes whatever the switch says: {visible}"
        );
      }
    }
  }

  const OVERFLOW_RULE: &str = "view, blur-view, x-blur-view { overflow: visible; }";

  const DISPLAY_RULE_END: &str = "x-blur-view { display: linear; }";

  const INHERITANCE_RULE: &str = "view > text, view > wrapper, view > wrapper > text \
                                    { color: inherit; text-decoration: inherit; }";

  #[test]
  fn default_config_is_linear_and_overflow_visible() {
    let config = PageConfig::default();
    assert!(config.default_display_linear);
    assert!(config.default_overflow_visible);
    assert!(!config.enable_css_inheritance);

    let sheet = ua_stylesheet_for(config);
    assert!(sheet.contains(DISPLAY_RULE_END));
    assert!(sheet.contains(OVERFLOW_RULE));
    assert!(sheet.contains("box-sizing: border-box;"));
    assert!(!sheet.contains(INHERITANCE_RULE));
  }

  #[test]
  fn the_css_selector_switch_leaves_the_sheet_unchanged() {
    let standard = ua_stylesheet_for(PageConfig::default());
    let config = PageConfig {
      enable_css_selector: false,
      ..PageConfig::default()
    };
    assert_eq!(SheetConfig::of(config), SheetConfig::STANDARD);
    assert_eq!(ua_stylesheet_for(config), standard);
  }

  #[test]
  fn the_overflow_clipped_sheet_is_the_standard_one_without_visible_overflow() {
    let clipped = ua_stylesheet(SheetConfig::OVERFLOW_CLIPPED);
    assert_eq!(
      clipped,
      ua_stylesheet_for(PageConfig {
        default_overflow_visible: false,
        ..PageConfig::default()
      })
    );
    assert!(!clipped.contains(OVERFLOW_RULE));
    assert!(clipped.contains(DISPLAY_RULE_END));
  }

  #[test]
  fn ua_switches_drop_the_declarations_they_gate() {
    let sheet = ua_stylesheet_for(PageConfig {
      default_display_linear: false,
      default_overflow_visible: false,
      enable_css_selector: true,
      enable_css_inheritance: false,
    });
    assert!(!sheet.contains(DISPLAY_RULE_END));
    assert!(!sheet.contains(OVERFLOW_RULE));
    assert!(!sheet.contains(INHERITANCE_RULE));
  }

  #[test]
  fn an_editing_host_preserves_white_space_by_default_only() {
    use crate::link::stylo::computed_values::white_space_collapse::T as Collapse;

    let mut document = document();
    let hosts: Vec<(crate::link::NodeId, bool)> = [
      ("", true),
      ("true", true),
      ("plaintext-only", true),
      ("FALSE", false),
      ("false", false),
    ]
    .into_iter()
    .map(|(value, editable)| {
      let view = child(&mut document, "view", "");
      document.set_attribute(view, "contenteditable", value);
      (view, editable)
    })
    .collect();
    let normal = child(&mut document, "view", "white-space: normal;");
    document.set_attribute(normal, "contenteditable", "");
    let hidden = child(&mut document, "view", "display: none;");
    document.set_attribute(hidden, "contenteditable", "");
    document.layout();
    let collapse = |view| {
      *style_of(&document, view)
        .get_inherited_text()
        .get_white_space_collapse()
    };
    let display = |view| *style_of(&document, view).get_box().get_display();
    for (view, editable) in hosts {
      assert_ne!(display(view), Display::None);
      assert_eq!(collapse(view) == Collapse::Preserve, editable);
      assert_eq!(document.is_editing_host(view), editable);
    }
    assert_eq!(collapse(normal), Collapse::Collapse);
    assert_eq!(display(hidden), Display::None);
  }

  #[test]
  fn the_css_inheritance_switch_exchanges_two_sets_of_rules_and_nothing_else() {
    let off = ua_stylesheet_for(PageConfig::default());
    let on = ua_stylesheet_for(PageConfig {
      enable_css_inheritance: true,
      ..PageConfig::default()
    });

    assert_eq!(
      on.lines().filter(|line| *line == INHERITANCE_RULE).count(),
      1
    );
    assert_eq!(off.matches(HOST_FONT_RULES).count(), 1);
    assert_eq!(
      on.replacen(&format!("{INHERITANCE_RULE}\n"), HOST_FONT_RULES, 1),
      off
    );
  }

  #[test]
  fn the_ua_sheet_is_important_free_apart_from_the_recorded_exceptions() {
    const ALLOWED: [&str; 20] = [
      "viewpager, x-viewpager-ng { flex-direction: row !important; \
             linear-direction: row !important; flex-wrap: nowrap !important; }",
      "viewpager-item, x-viewpager-item-ng { position: relative !important; }",
      "x-swiper > x-swiper-item { width: 100% !important; }",
      "x-swiper[vertical]:not([vertical=\"false\"]) > x-swiper-item { height: 100% !important; }",
      "x-swiper[mode=\"carousel\"]:is(:not([vertical]), [vertical=\"false\"]) > x-swiper-item \
             { width: 80% !important; }",
      "x-swiper[mode=\"carousel\"][vertical]:not([vertical=\"false\"]) > x-swiper-item \
             { height: 80% !important; }",
      "x-swiper:is([mode=\"flat-coverflow\"], [mode=\"coverflow\"]):is(:not([vertical]), \
             [vertical=\"false\"]) > x-swiper-item { width: 60% !important; }",
      "x-swiper:is([mode=\"flat-coverflow\"], [mode=\"coverflow\"])[vertical]:not([vertical=\"false\"]) \
             > x-swiper-item { height: 60% !important; }",
      "x-refresh-view:not([enable-refresh=\"false\"]) > x-refresh-header:first-of-type \
             { position: relative !important; }",
      "x-refresh-view:not([enable-loadmore=\"false\"]) > x-refresh-footer:first-of-type \
             { position: relative !important; }",
      "x-refresh-view > :not(x-refresh-header, x-refresh-footer) \
             { overscroll-behavior-y: auto !important; }",
      "scroll-coordinator, x-foldview-ng { overflow-y: scroll !important; }",
      "scroll-coordinator, x-foldview-ng { flex-direction: column !important; \
             linear-direction: column !important; }",
      "scroll-coordinator[enable-scroll=\"false\"], scroll-coordinator[scroll-enable=\"false\"], \
             x-foldview-ng[enable-scroll=\"false\"], x-foldview-ng[scroll-enable=\"false\"] \
             { overflow-y: hidden !important; }",
      "scroll-coordinator-header, x-foldview-header-ng { position: absolute !important; }",
      "scroll-coordinator-toolbar, x-foldview-toolbar-ng { position: sticky !important; }",
      "scroll-coordinator-slot, x-foldview-slot-ng { position: absolute !important; }",
      ":where(:popover-open)::backdrop { position: fixed; inset: 0; \
             pointer-events: none !important; background-color: transparent; }",
      "overlay > :not(:first-child), x-overlay-ng > :not(:first-child) \
             { display: none !important; }",
      "text > image, text > wrapper > image, inline-text > image, \
             inline-text > wrapper > image, text > inline-truncation > image, \
             text > inline-truncation > wrapper > image { padding: 0 !important; }",
    ];

    for config in [
      PageConfig::default(),
      PageConfig {
        default_display_linear: false,
        default_overflow_visible: false,
        enable_css_selector: false,
        enable_css_inheritance: false,
      },
      PageConfig {
        enable_css_inheritance: true,
        ..PageConfig::default()
      },
    ] {
      let sheet = ua_stylesheet_for(config);
      let important: Vec<&str> = sheet.lines().filter(|line| line.contains('!')).collect();
      assert_eq!(
        important, ALLOWED,
        "a UA-origin important declaration outranks author `!important`, \
                 so the set of them is fixed by §D.15's recorded exceptions"
      );
    }
  }

  #[test]
  fn the_common_rules_follow_the_two_switches() {
    let mut all = String::new();
    write_common_rules(SheetConfig::STANDARD, &mut all);
    assert!(all.contains("x-blur-view { display: linear; }"));
    assert!(all.contains("view, blur-view, x-blur-view { overflow: visible; }"));
    assert!(all.ends_with("wrapper { display: contents; }\n"));

    let mut bare = String::new();
    write_common_rules(
      SheetConfig::of(PageConfig {
        default_display_linear: false,
        default_overflow_visible: false,
        ..PageConfig::default()
      }),
      &mut bare,
    );
    assert!(!bare.contains("display: linear"));
    assert!(!bare.contains("overflow: visible"));
    assert_eq!(SheetConfig::STANDARD.block_display(), "linear");
    assert_eq!(
      SheetConfig::OVERFLOW_CLIPPED.inheritance_rules(),
      HOST_FONT_RULES
    );
  }
}
