// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! What the engine asks of the browser about fonts, and what it tells it.
//!
//! The engine has no font. `FontHost` is the engine Worker's side of it: it
//! gives each document a `TextMeasurer`, which answers from a canvas, and it
//! makes the faces of the card's `@font-face` rules known to that canvas and to
//! the page that draws the text (`docs/ui-ops.md`, "Fonts"). The binding
//! implements it for wasm32 over a JavaScript object, and a test over
//! arithmetic.
//!
//! The rules are read before every layout, so that a face is known to the
//! canvas when the first text that names it is measured: measuring starts the
//! load of a face, and until the file is there the answers are those of the
//! next family in the list. Whoever holds the faces names the family again when
//! the file has come (`Engine::fonts_changed`).
//!
//! A canvas and a `FontFace` take CSS text. `font_shorthand` and
//! `source_text` write it from the typed values, so that the text is made in one
//! place and its syntax is tested without a browser. The width of a font is a
//! keyword for a canvas, so the engine names the nearest one: a percentage
//! between two keywords is measured at a keyword and drawn at the percentage.
//!
//! Text that names no family has the computed `font-family` of the element the
//! card is in, as in web-core. The page sends it as CSS text when the card
//! starts, and the engine crate makes a sheet of it that its UA rules read
//! (`host_font_family_sheet`). A text that is no `font-family` value sets nothing,
//! and the card's font is then the `sans-serif` of those rules.

use std::fmt::{Debug, Write};
use std::rc::Rc;

use cssparser::serialize_string;
use rustc_hash::FxHashMap;
use web_core_engine::link::{
  DeclaredFontFace, Document, FontDescription, FontFaceChanges, FontFaceId, FontFaceSource,
  FontSlant, TextMeasurer, ToCss, UserAgentStylesheet,
};
use web_core_engine::lynx::host_font_family_sheet;

pub(crate) trait FontHost: Debug {
  fn measurer(&self) -> Box<dyn TextMeasurer>;

  fn declare(&self, face: &DeclaredFontFace);

  fn remove(&self, face: FontFaceId);
}

const STRETCHES: [(f32, &str); 9] = [
  (50.0, "ultra-condensed"),
  (62.5, "extra-condensed"),
  (75.0, "condensed"),
  (87.5, "semi-condensed"),
  (100.0, "normal"),
  (112.5, "semi-expanded"),
  (125.0, "expanded"),
  (150.0, "extra-expanded"),
  (200.0, "ultra-expanded"),
];

#[derive(Debug)]
pub(super) struct Fonts {
  pub(super) host: Rc<dyn FontHost>,
  families: FxHashMap<FontFaceId, String>,
  host_family: Option<UserAgentStylesheet>,
}

fn css_string(value: &str) -> String {
  let mut out = String::with_capacity(value.len() + 2);
  let _ = serialize_string(value, &mut out);
  out
}

pub(crate) fn font_shorthand(font: &FontDescription) -> String {
  let mut text = match font.slant {
    FontSlant::Normal => String::new(),
    FontSlant::Italic => "italic ".to_owned(),
    FontSlant::Oblique { degrees } => format!("oblique {degrees}deg "),
  };
  let _ = write!(
    text,
    "{} {}px {}",
    font.weight,
    font.size,
    font.family.to_css_string()
  );
  text
}

pub(crate) fn stretch_keyword(stretch: f32) -> &'static str {
  let distance = |(width, _): &(f32, &str)| (width - stretch).abs();
  STRETCHES
    .iter()
    .min_by(|a, b| distance(a).total_cmp(&distance(b)))
    .map_or("normal", |(_, keyword)| keyword)
}

pub(crate) fn source_text(sources: &[FontFaceSource]) -> String {
  let sources: Vec<String> = sources
    .iter()
    .map(|source| match source {
      FontFaceSource::Local(name) => format!("local({})", css_string(name)),
      FontFaceSource::Url { url, format, tech } => {
        let mut text = format!("url({})", css_string(url));
        if let Some(format) = format {
          let _ = write!(text, " format({format})");
        }
        if let Some(tech) = tech {
          let _ = write!(text, " tech({tech})");
        }
        text
      }
    })
    .collect();
  sources.join(", ")
}

impl Fonts {
  #[cfg(test)]
  pub(super) fn new(host: Rc<dyn FontHost>) -> Self {
    Self::with_host_family(host, None)
  }

  pub(super) fn with_host_family(host: Rc<dyn FontHost>, css: Option<&str>) -> Self {
    Self {
      host,
      families: FxHashMap::default(),
      host_family: css.and_then(host_font_family_sheet),
    }
  }

  pub(super) fn set_host_family(&mut self, document: &mut Document, css: &str) {
    if self.host_family.is_none() {
      self.host_family = host_font_family_sheet(css);
      if let Some(sheet) = &self.host_family {
        document.add_user_agent_stylesheet(sheet);
      }
    }
  }

  pub(super) fn host_family_sheet(&self) -> Option<&UserAgentStylesheet> {
    self.host_family.as_ref()
  }

  pub(super) fn follow_faces(&mut self, document: &mut Document) -> bool {
    let FontFaceChanges { declared, removed } = document.take_font_face_changes();
    let mut changed: Vec<String> = Vec::new();
    for face in removed {
      self.host.remove(face);
      changed.extend(self.families.remove(&face));
    }
    for face in declared {
      self.host.declare(&face);
      changed.push(face.family.clone());
      self.families.insert(face.id, face.family);
    }
    if changed.is_empty() {
      return false;
    }
    let changed: Vec<&str> = changed.iter().map(String::as_str).collect();
    document.fonts_changed(&changed);
    true
  }
}

#[cfg(test)]
mod tests {
  use super::{font_shorthand, stretch_keyword};
  use crate::engine::tests::{Page, ROOT};
  use web_core_engine::link::layout::Direction;
  use web_core_engine::link::{FontDescription, FontSlant};

  #[test]
  fn a_font_is_the_text_a_canvas_takes() {
    let mut page = Page::new("");
    let family = "font-family: \"My Font\", Arial, system-ui, monospace";
    let text = page.el(ROOT, "text", family);
    page.flush();
    let style = page.engine.document().get(text).expect("live");
    let style = style.computed_style().expect("styled");
    let font = |slant, size| FontDescription {
      family: style.get_font().font_family.clone(),
      size,
      weight: 650.0,
      slant,
      stretch: 100.0,
      letter_spacing: 0.0,
      direction: Direction::Ltr,
    };
    let families = "My Font, Arial, system-ui, monospace";
    for (slant, size, text) in [
      (FontSlant::Normal, 12.5, "650 12.5px"),
      (FontSlant::Italic, 12.0, "italic 650 12px"),
      (
        FontSlant::Oblique { degrees: 10.0 },
        12.0,
        "oblique 10deg 650 12px",
      ),
    ] {
      let shorthand = font_shorthand(&font(slant, size));
      assert_eq!(shorthand, format!("{text} {families}"));
    }
  }

  #[test]
  fn a_stretch_is_the_nearest_keyword() {
    for (stretch, keyword) in [
      (10.0, "ultra-condensed"),
      (75.0, "condensed"),
      (90.0, "semi-condensed"),
      (100.0, "normal"),
      (130.0, "expanded"),
      (400.0, "ultra-expanded"),
    ] {
      assert_eq!(stretch_keyword(stretch), keyword, "{stretch}");
    }
  }
}
