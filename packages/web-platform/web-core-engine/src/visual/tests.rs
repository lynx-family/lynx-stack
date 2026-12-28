// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! What `content-visibility: auto` reads of the visual order: the used value
//! of `transform-style`, the offsets a scroll container can take, and which
//! boxes clips, scrolling, projection, blur, sticking, anchoring and
//! animation leave on the screen.
#![allow(clippy::float_cmp)]

use euclid::default::{Point2D, Vector2D};

use super::{offset_window_axis, relevance_window_axis, stacking};
use crate::layout::skips_contents;
use crate::test_common::Doc;
use crate::tree::document::NodeId;

const BASE: &str = "
    page { display: flex; flex-direction: column; position: relative;
           width: 800px; height: 600px; }
    view { display: flex; flex-direction: column; flex: none; }
    .auto { content-visibility: auto; width: 20px; height: 20px; }";

fn page(css: &str) -> Doc {
  Doc::with_css(&format!("{BASE}\n{css}"))
}

fn relevant(doc: &mut Doc, id: NodeId) -> bool {
  doc.dom.layout_with_relevance();
  !skips_contents(doc.dom.get(id).expect("live"), &doc.style(id))
}

fn chain(doc: &mut Doc, specs: &[&str]) -> Vec<NodeId> {
  let mut parent = doc.root;
  specs
    .iter()
    .map(|spec| {
      parent = doc.el(parent, spec);
      parent
    })
    .collect()
}

#[test]
fn a_box_is_cut_only_by_the_clips_of_its_containing_block_chain() {
  for (position, expected) in [
    ("position: relative; left: 100px;", false),
    ("position: absolute; left: 100px; top: 0;", true),
    ("position: fixed; left: 100px; top: 0;", true),
    ("position: fixed; left: 900px; top: 0;", false),
  ] {
    let mut doc = page(&format!(
      ".clip {{ overflow: clip; width: 50px; height: 50px; }} .auto {{ {position} }}"
    ));
    let auto = chain(&mut doc, &["view.clip", "view.auto"])[1];
    assert_eq!(relevant(&mut doc, auto), expected, "{position}");

    let clip = doc
      .dom
      .get(auto)
      .and_then(crate::tree::node::Node::flat_parent_id);
    doc.set_inline(clip.expect("in the clip"), "transform: translateX(0px)");
    assert!(
      !relevant(&mut doc, auto),
      "{position}: a transformed clip contains every positioned box"
    );
  }
}

#[test]
fn an_absolute_box_does_not_scroll_with_a_scroller_that_does_not_contain_it() {
  let mut doc = page(
    ".scroller { overflow: scroll; width: 100px; height: 100px; }
         .tall { width: 10px; height: 3000px; }
         .auto { position: absolute; left: 0; top: 0; }",
  );
  let scroller = doc.el(doc.root, "view.scroller");
  let auto = doc.el(scroller, "view.auto");
  doc.el(scroller, "view.tall");
  assert!(relevant(&mut doc, auto));
  doc.dom.scroll_to(scroller, Vector2D::new(0.0, 2000.0));
  assert!(relevant(&mut doc, auto));
  doc.set_inline(scroller, "position: relative");
  assert!(!relevant(&mut doc, auto));
}

#[test]
fn a_projected_box_is_judged_where_the_perspective_puts_it() {
  let mut doc = page(
    ".stage { position: absolute; left: 0; top: 0; width: 800px; height: 600px;
                  perspective: 400px; }
         .auto { position: absolute; left: 780px; top: 290px; }",
  );
  let auto = chain(&mut doc, &["view.stage", "view.auto"])[1];
  doc.set_inline(auto, "transform: translateZ(-100px)");
  assert!(
    relevant(&mut doc, auto),
    "away from the eye, toward the centre"
  );
  doc.set_inline(auto, "transform: translateZ(200px)");
  assert!(!relevant(&mut doc, auto), "twice as far from the centre");
}

#[test]
fn a_box_in_a_turned_plane_is_judged_in_that_plane() {
  let mut doc = page(
    ".stage { position: absolute; left: 0; top: 0; width: 800px; height: 600px;
                  perspective: 400px; }
         .turned { position: absolute; left: 300px; top: 200px; width: 200px; height: 200px;
                   transform: rotateY(20deg); }
         .auto { position: absolute; top: 90px; }",
  );
  let auto = chain(&mut doc, &["view.stage", "view.turned", "view.auto"])[2];
  doc.set_inline(auto, "left: 90px");
  assert!(relevant(&mut doc, auto));
  doc.set_inline(auto, "left: 90px; top: 2000px");
  assert!(!relevant(&mut doc, auto));
}

#[test]
fn a_blurred_group_keeps_the_boxes_whose_ink_reaches_the_viewport() {
  let mut doc = page(
    ".group { position: absolute; left: 0; top: 0; width: 100px; height: 100px; }
         .auto { position: absolute; left: 0; top: 640px; }",
  );
  let nodes = chain(&mut doc, &["view.group", "view.auto"]);
  assert!(!relevant(&mut doc, nodes[1]));
  doc.set_inline(nodes[0], "filter: blur(20px)");
  assert!(relevant(&mut doc, nodes[1]), "60px of ink over a 40px gap");
  doc.set_inline(nodes[0], "filter: blur(10px)");
  assert!(!relevant(&mut doc, nodes[1]));
}

#[test]
fn an_invisible_group_hands_its_auto_box_to_the_group_around_it() {
  for inner in ["opacity: 0.5", "opacity: 0.5; visibility: hidden"] {
    let mut doc = page(
      ".group { position: absolute; left: 0; top: 0; width: 100px; height: 100px;
                      filter: blur(20px); visibility: hidden; }
             .auto { position: absolute; left: 0; top: 640px; }",
    );
    let group = doc.el(doc.root, "view.group");
    let auto = doc.el(group, "view.auto");
    doc.set_inline(auto, inner);
    assert!(
      !relevant(&mut doc, auto),
      "{inner}: nothing is drawn blurred"
    );
    doc.set_inline(auto, &format!("{inner}; top: 90px"));
    assert!(relevant(&mut doc, auto), "{inner}");
  }
}

#[test]
fn a_sticky_box_is_judged_over_the_range_it_can_stick_in() {
  let mut doc = page(
    ".scroller { overflow: scroll; width: 100px; height: 100px; }
         .content { width: 100px; height: 3000px; }
         .auto { position: sticky; }",
  );
  let nodes = chain(&mut doc, &["view.scroller", "view.content", "view.auto"]);
  doc.dom.layout_with_relevance();
  doc.dom.scroll_to(nodes[0], Vector2D::new(0.0, 1000.0));
  assert!(!relevant(&mut doc, nodes[2]), "no inset: scrolled away");
  doc.set_inline(nodes[2], "top: 0px");
  assert!(relevant(&mut doc, nodes[2]));
}

#[test]
fn a_moving_box_is_judged_over_its_whole_animation() {
  for (to, expected) in [("0px", true), ("800px", false)] {
    let mut doc = page(&format!(
      "@keyframes slide {{ from {{ transform: translateY(900px); }}
                                 to {{ transform: translateY({to}); }} }}
             .auto {{ position: absolute; left: 0; top: 0;
                      animation: slide 10s linear infinite; }}"
    ));
    let auto = doc.el(doc.root, "view.auto");
    doc.dom.layout();
    doc.dom.advance_animations(0.0);
    doc.dom.advance_animations(0.1);
    assert_eq!(relevant(&mut doc, auto), expected, "to {to}");
  }
}

#[test]
fn an_anchored_box_is_judged_where_its_scrolled_anchor_takes_it() {
  let mut doc = page(
    ".scroller { overflow: scroll; width: 200px; height: 600px; }
         .content { width: 200px; height: 5000px; }
         .anchor { anchor-name: --a; width: 40px; height: 30px; margin-top: 3000px; }
         .auto { position: absolute; position-anchor: --a; position-area: bottom center; }",
  );
  let nodes = chain(&mut doc, &["view.scroller", "view.content", "view.anchor"]);
  let auto = doc.el(doc.root, "view.auto");
  assert!(!relevant(&mut doc, auto));
  doc.dom.scroll_to(nodes[0], Vector2D::new(0.0, 2800.0));
  assert!(relevant(&mut doc, auto));
}

#[test]
fn a_scrolled_box_switches_to_its_fallback_and_back() {
  let mut doc = page(
    ".cb { position: relative; width: 400px; height: 400px; }
         .scroller { overflow: scroll; width: 400px; height: 400px; }
         .content { width: 400px; height: 1000px; }
         .anchor { anchor-name: --a; width: 40px; height: 30px; margin-top: 250px; }
         .anchored { position: absolute; position-anchor: --a; position-area: top;
                     position-try-fallbacks: flip-block; width: 10px; height: 150px; }",
  );
  let nodes = chain(&mut doc, &["view.cb", "view.scroller", "view.content"]);
  doc.el(nodes[2], "view.anchor");
  let anchored = doc.el(nodes[0], "view.anchored");
  doc.dom.layout_with_relevance();
  let mut chosen_at = |offset: f32| {
    doc.dom.scroll_to(nodes[1], Vector2D::new(0.0, offset));
    let changed = doc.dom.redetermine_scrolled_fallbacks();
    doc.dom.layout_with_relevance();
    assert!(!doc.dom.redetermine_scrolled_fallbacks(), "once");
    (
      changed,
      doc.dom.anchor_outcome(anchored).expect("reported").chosen,
    )
  };
  assert_eq!(chosen_at(100.0), (false, 0), "above the anchor: 0..150");
  assert_eq!(chosen_at(200.0), (true, 1), "below the anchor: 80..230");
  assert_eq!(
    chosen_at(0.0),
    (true, 0),
    "280..430 overflows, the base fits again"
  );
}

fn window(offset: f32, reach: f32) -> (f32, f32) {
  let (max, extent) = (2000.0, 100.0);
  relevance_window_axis(
    offset_window_axis(offset, max, extent, false),
    reach,
    max,
    extent,
    false,
  )
}

#[test]
fn a_reach_stretches_the_window_on_its_own_side_up_to_three_scrollports() {
  assert_eq!(window(500.0, 0.0), (400.0, 600.0));
  assert_eq!(window(500.0, 150.0), (400.0, 750.0));
  assert_eq!(window(500.0, 1000.0), (400.0, 900.0), "capped ahead");
  assert_eq!(window(500.0, -150.0), (250.0, 600.0));
  assert_eq!(window(500.0, -1000.0), (100.0, 600.0), "capped behind");
  assert_eq!(
    window(150.0, -300.0),
    (0.0, 250.0),
    "never before the start"
  );
  assert_eq!(
    window(1700.0, 300.0),
    (1600.0, 2000.0),
    "never past the end"
  );
}

#[test]
fn a_circular_axis_admits_its_whole_range_whatever_the_reach() {
  let window = offset_window_axis(200.0, 2000.0, 100.0, true);
  assert_eq!(window, (0.0, 2000.0));
  assert_eq!(
    relevance_window_axis(window, 150.0, 2000.0, 100.0, true),
    window
  );
}

#[test]
fn every_grouping_value_forces_a_flat_used_value() {
  let mut doc =
    Doc::with_css("page { display: flex; } .cube { display: flex; transform-style: preserve-3d; }");
  doc.add_ua_css(
    ".flow { display: block; width: 100px; }
         .inline { display: inline; transform-style: preserve-3d; }",
  );
  let cube = doc.el(doc.root, "view.cube");
  let flow = doc.el(doc.root, "view.flow");
  let inline = doc.el(flow, "view.inline");
  doc.flush();
  let used = |doc: &Doc, node: NodeId| {
    stacking::used_preserve_3d(doc.dom.get(node).expect("live"), &doc.style(node))
  };
  assert!(used(&doc, cube), "nothing groups the cube");
  assert!(!used(&doc, inline), "an inline box is not transformable");
  for grouping in [
    "overflow: hidden",
    "overflow: clip",
    "overflow-x: clip",
    "overflow-y: scroll",
    "opacity: 0.5",
    "filter: blur(2px)",
    "backdrop-filter: blur(2px)",
    "clip-path: inset(2px)",
    "mask-image: linear-gradient(red, blue)",
    "contain: paint",
    "content-visibility: auto",
  ] {
    doc.set_inline(cube, grouping);
    doc.flush();
    assert_eq!(
      doc.value(cube, "transform-style"),
      "preserve-3d",
      "{grouping}: the computed value stays",
    );
    assert!(!used(&doc, cube), "{grouping} forces a flat used value");
  }
  doc.set_inline(cube, "");
  doc.flush();
  assert!(used(&doc, cube));
}

#[test]
fn an_animated_opacity_forces_a_flat_used_value() {
  let mut doc = page(
    ".cube { transform-style: preserve-3d; animation: fade 1s linear infinite; }
         @keyframes fade { from { opacity: 1; } to { opacity: 0.5; } }",
  );
  let cube = doc.el(doc.root, "view.cube");
  doc.dom.layout();
  doc.dom.advance_animations(0.0);
  doc.dom.advance_animations(0.25);
  let node = doc.dom.get(cube).expect("live");
  assert!(node.animates_opacity());
  assert!(!stacking::used_preserve_3d(node, &doc.style(cube)));
}

#[test]
fn a_participant_of_a_3d_context_composes_its_depth_before_flattening() {
  for (style, expected) in [("preserve-3d", true), ("flat", false)] {
    let mut doc = page(&format!(
      ".turned {{ position: absolute; left: 0; top: 0; width: 100px; height: 100px;
                        transform: rotateY(90deg); transform-style: {style}; }}
             .back {{ position: absolute; left: 40px; top: 40px;
                      transform: rotateY(-90deg) translateX(-1000px); }}"
    ));
    let auto = chain(&mut doc, &["view.turned", "view.auto.back"])[1];
    doc.dom.layout();
    let expected_x = if expected { 50.0 - 1010.0 } else { 50.0 };
    let (x, _) = mapped(&mut doc, auto, 0.0, 0.0);
    assert!((x - expected_x).abs() < 1.0, "{style}: {x}");
  }
}

fn mapped(doc: &mut Doc, auto: NodeId, x: f32, y: f32) -> (f32, f32) {
  doc.dom.layout();
  let order = order_of(doc, auto);
  let point = order.auto_boxes[0]
    .transform
    .transform_point2d(Point2D::new(x, y))
    .expect("affine");
  (point.x, point.y)
}

fn close(found: (f32, f32), expected: (f32, f32), what: &str) {
  assert!(
    (found.0 - expected.0).abs() < 0.5 && (found.1 - expected.1).abs() < 0.5,
    "{what}: {found:?}, not {expected:?}"
  );
}

#[test]
fn an_offset_path_puts_the_anchor_on_the_path_and_turns_the_box() {
  for (declared, expected) in [
    (
      r#"path("M 0 0 L 100 0"); offset-distance: 100%; offset-rotate: 0deg"#,
      (50.0, -50.0),
    ),
    (
      r#"path("M 0 0 L 0 100"); offset-distance: 50%"#,
      (50.0, 0.0),
    ),
    (
      r#"path("M 0 0 L 100 0"); offset-distance: 0; offset-rotate: 90deg"#,
      (50.0, -50.0),
    ),
    (
      r#"path("M 0 0 L 0 100"); offset-distance: 50%; offset-rotate: reverse"#,
      (50.0, 0.0),
    ),
    (
      r#"path("M 0 0 L 100 0 L 100 100 L 0 100 Z"); offset-distance: 550px; offset-rotate: 0deg"#,
      (50.0, 0.0),
    ),
    (
      r#"path("M 0 0 L 100 0"); offset-distance: 250px; offset-rotate: 0deg"#,
      (50.0, -50.0),
    ),
    (
      "circle(50px); offset-distance: 25%; offset-rotate: 0deg",
      (0.0, 50.0),
    ),
    (
      "inset(10px); offset-distance: 0; offset-rotate: 0deg",
      (-40.0, -40.0),
    ),
    (
      "inset(10px); offset-distance: 25%; offset-rotate: 0deg",
      (40.0, -40.0),
    ),
    (
      r#"path("M 0 50 A 50 50 0 0 1 100 50"); offset-distance: 50%; offset-rotate: 0deg"#,
      (0.0, -50.0),
    ),
  ] {
    let mut doc = page("");
    let auto = doc.el(doc.root, "view.auto");
    doc.set_inline(
      auto,
      &format!(
        "position: absolute; left: 0; top: 0; width: 100px; height: 100px;
                 offset-path: {declared}"
      ),
    );
    close(mapped(&mut doc, auto, 0.0, 0.0), expected, declared);
  }
}

#[test]
fn perspective_reaches_box_children_and_no_deeper_descendant() {
  let css = ".stage { position: absolute; left: 0; top: 0; width: 200px; height: 200px;
                        perspective: 100px; }
               .contents { display: contents; transform: translateX(100px); overflow: hidden; }
               .mid { position: absolute; left: 75px; top: 75px; width: 50px; height: 50px; }
               .auto { position: absolute; width: 50px; height: 50px;
                       transform: translateZ(50px); }";
  for (wrapper, place, expected) in [
    ("view.contents", "left: 75px; top: 75px", (50.0, 50.0)),
    ("view.mid", "left: 0; top: 0", (75.0, 75.0)),
  ] {
    let mut doc = page(css);
    let auto = chain(&mut doc, &["view.stage", wrapper, "view.auto"])[2];
    doc.set_inline(auto, place);
    close(mapped(&mut doc, auto, 0.0, 0.0), expected, wrapper);
  }
}

#[test]
fn a_percentage_translate_resolves_against_the_border_box() {
  let mut doc = page(".auto { transform: translate(50%, 50%); }");
  let auto = doc.el(doc.root, "view.auto");
  doc.set_inline(auto, "width: 200px; height: 100px");
  assert_eq!(mapped(&mut doc, auto, 0.0, 0.0), (100.0, 50.0));
}

#[test]
fn a_top_layer_box_leaves_its_ancestors_scroller_and_transform() {
  let mut doc = page(
    ".scroller { overflow: scroll; width: 200px; height: 200px;
                     transform: translateX(2000px); }
         .tall { width: 200px; height: 1000px; }
         .auto { position: fixed; left: 300px; top: 100px; }",
  );
  doc.add_ua_css(".auto { -servo-top-layer: auto; }");
  let scroller = doc.el(doc.root, "view.scroller");
  doc.el(scroller, "view.tall");
  let auto = doc.el(scroller, "view.auto");
  doc.dom.add_to_top_layer(auto, true);
  doc.dom.layout();
  doc.dom.scroll_to(scroller, Vector2D::new(0.0, 300.0));
  assert_eq!(mapped(&mut doc, auto, 0.0, 0.0), (300.0, 100.0));
  let order = order_of(&mut doc, auto);
  assert!(order.auto_boxes[0].space.is_none() && order.auto_boxes[0].clip.is_none());
}

fn admitted(doc: &mut Doc, auto: NodeId) -> bool {
  doc.dom.layout();
  let order = order_of(doc, auto);
  let mut plan = super::cull::CullPlan::default();
  plan.resolve(&doc.dom, &order);
  plan.admits(&order, &order.auto_boxes[0])
}

fn running(doc: &mut Doc) {
  doc.dom.layout();
  doc.dom.advance_animations(0.0);
  doc.dom.advance_animations(0.25);
}

#[test]
fn a_list_under_a_moving_card_is_judged_by_its_own_window() {
  let mut doc = page(
    ".card { position: relative; animation: slide 1s linear infinite; }
         .list { overflow: scroll; width: 300px; height: 120px; }
         .auto { width: 100px; height: 40px; }
         .free { position: absolute; left: -500px; top: 0; }
         @keyframes slide { from { transform: translateX(0px); }
                            to { transform: translateX(600px); } }",
  );
  let nodes = chain(&mut doc, &["view.card", "view.list"]);
  let rows: Vec<_> = (0..40).map(|_| doc.el(nodes[1], "view.auto")).collect();
  let free = doc.el(nodes[0], "view.auto.free");
  running(&mut doc);
  assert!(admitted(&mut doc, free), "the slide can carry it into view");
  assert!(admitted(&mut doc, rows[0]), "inside the list's window");
  assert!(!admitted(&mut doc, rows[39]), "past the list's window");
}

#[test]
fn an_animation_with_no_known_reach_admits_and_a_known_one_decides() {
  for (keyframes, expected) in [
    ("", false),
    (
      "from { transform: scale(0); } to { transform: scale(1); }",
      true,
    ),
    (
      "from { transform: skewX(0deg); } to { transform: skewX(5deg); }",
      true,
    ),
    (
      "from { transform: translateX(0px); } to { transform: translateX(100px); }",
      false,
    ),
  ] {
    let mut doc = page(&format!(
      ".auto {{ position: absolute; left: 5000px; top: 20px; }}
             .run {{ animation: run 1s linear infinite; }}
             @keyframes run {{ {keyframes} }}"
    ));
    let class = if keyframes.is_empty() { "" } else { ".run" };
    let auto = doc.el(doc.root, &format!("view.auto{class}"));
    running(&mut doc);
    assert_eq!(admitted(&mut doc, auto), expected, "{keyframes}");
  }
}

#[test]
fn a_moving_plane_admits_everything_inside_it() {
  let css = ".stage { position: absolute; left: 0; top: 0; width: 800px; height: 600px;
                        perspective: 400px; }
               .card { position: absolute; left: 300px; top: 200px; width: 200px; height: 200px;
                       transform: rotateY(20deg); }
               .auto { position: absolute; left: 90px; top: 2000px; }
               @keyframes swing { from { transform: rotateY(20deg); }
                                  to { transform: rotateY(60deg); } }";
  for (animation, expected) in [("", false), ("animation: swing 1s linear infinite", true)] {
    let mut doc = page(css);
    let nodes = chain(&mut doc, &["view.stage", "view.card", "view.auto"]);
    doc.set_inline(nodes[1], animation);
    running(&mut doc);
    assert_eq!(admitted(&mut doc, nodes[2]), expected, "{animation}");
  }
}

#[test]
fn a_blur_is_cut_by_the_clips_inside_its_group_and_not_by_the_ones_around_it() {
  let css = ".card { position: absolute; left: 100px; top: 100px; width: 100px; height: 100px;
                       overflow: clip; }
               .group { position: absolute; left: 0; top: 0; width: 100px; height: 100px;
                        filter: blur(10px); }
               .auto { position: absolute; left: 140px; top: 40px; width: 10px; height: 10px; }";
  for (own_clip, expected) in [("", true), ("overflow: clip", false)] {
    let mut doc = page(css);
    let nodes = chain(&mut doc, &["view.card", "view.group", "view.auto"]);
    doc.set_inline(nodes[1], own_clip);
    assert_eq!(admitted(&mut doc, nodes[2]), expected, "{own_clip}");
  }
}

#[test]
fn a_blurs_reach_grows_by_what_an_animation_inside_the_group_shrinks() {
  let mut doc = page(
    ".group { position: absolute; left: 0; top: 0; width: 800px; height: 600px;
                  filter: blur(10px); }
         .shrinker { position: relative; width: 2100px; height: 100px;
                     transform-origin: 0px 0px; animation: shrink 1s linear infinite; }
         .auto { position: absolute; left: 2050px; top: 40px; width: 10px; height: 10px; }
         @keyframes shrink { from { transform: scale(1); } to { transform: scale(0.4); } }",
  );
  let auto = chain(&mut doc, &["view.group", "view.shrinker", "view.auto"])[2];
  running(&mut doc);
  assert!(admitted(&mut doc, auto));
}

fn order_of(doc: &mut Doc, node: NodeId) -> super::VisualOrder {
  let mut visual = super::VisualState::default();
  doc
    .dom
    .build_visual_order(&mut visual, &std::iter::once(node).collect());
  visual.order
}
